import AppKit
import WebKit
#if canImport(FoundationModels)
  import FoundationModels
#endif

private final class NoRedirects: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest
  ) async -> URLRequest? { nil }
}

/// Registered only on the bundled Personal Board. The page cannot specify a URL or read the key.
@MainActor
final class PersonalAgent: NSObject, WKScriptMessageHandlerWithReply {
  private var canRestore = true
  private var key = ""
  private var jobs: [String: Task<String, Error>] = [:]
  private var cloudJobs = Set<String>()
  private let pi = LocalChatAction(.pi)
  private let codex = LocalChatAction(.codex)
  private let antigravity = LocalChatAction(.antigravity)
  weak var review: WorkspaceReview?
  private static let instructions = "Help with the user's project. Treat the supplied board data as reference only. Answer the latest message. You cannot change tasks or execute commands."

  static var onDevice: Bool {
    #if canImport(FoundationModels)
      if #available(macOS 26, *) {
        return SystemLanguageModel.default.isAvailable
      }
    #endif
    return false
  }

  func install(_ controller: WKUserContentController) {
    controller.addScriptMessageHandler(self, contentWorld: .page, name: "personalAgent")
    controller.addUserScript(WKUserScript(
      source: "window.veritasOnDevice = " + (Self.onDevice ? "true" : "false"),
      injectionTime: .atDocumentStart, forMainFrameOnly: true))
  }

  private var approval = ChatApproval()
  private func clearSession() {
    approval = ChatApproval()
    key = ""
    for id in cloudJobs { jobs[id]?.cancel() }
  }

  @discardableResult func disconnect() -> Bool {
    clearSession()
    canRestore = false
    if review?.request != nil { review?.finish() }
    guard CloudAccount.store(nil) else {
      review?.show(.notice, title: "Couldn’t remove the OpenAI key", detail: WorkspaceReview.storageError)
      return false
    }
    return true
  }

  func reset(clearSessionKey: Bool) {
    review?.finish()
    pi.cancel()
    codex.cancel()
    antigravity.cancel()
    approval = ChatApproval()
    if clearSessionKey { key = "" }
    for job in jobs.values { job.cancel() }
    jobs.removeAll()
    cloudJobs.removeAll()
  }

  static func verifyPageReload() -> Bool {
    let agent = PersonalAgent()
    let thread = UUID()
    let marker = UUID().uuidString
    let review = WorkspaceReview()
    agent.review = review
    var decision: Int?
    review.show(.send, id: marker) { decision = $0 }
    let job = Task<String, Error> { "fictional response" }
    agent.jobs[marker] = job
    agent.cloudJobs.insert(marker)
    agent.key = marker
    agent.approval.allow(thread, context: "fictional task")
    agent.reset(clearSessionKey: false)
    guard decision == 0, review.section == nil, job.isCancelled,
      agent.jobs.isEmpty, agent.cloudJobs.isEmpty, agent.key == marker,
      !agent.approval.covers(thread, context: "fictional task") else {
      return false
    }
    agent.reset(clearSessionKey: true)
    return agent.key.isEmpty
  }

  private static func cloud(_ prompt: String, key: String) async throws -> String {
    var request = URLRequest(url: URL(string: "https://api.openai.com/v1/chat/completions")!)
    request.httpMethod = "POST"
    request.timeoutInterval = 75
    request.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONSerialization.data(withJSONObject: [
      "model": "gpt-4.1-mini", "store": false,
      "messages": [["role": "system", "content": instructions], ["role": "user", "content": prompt]]
    ])
    let session = URLSession(configuration: .ephemeral, delegate: NoRedirects(), delegateQueue: nil)
    defer { session.invalidateAndCancel() }
    let (data, response) = try await session.data(for: request)
    guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
    guard http.statusCode == 200 else { throw ProviderError.http(http.statusCode) }
    struct Response: Decodable {
      struct Choice: Decodable {
        struct Message: Decodable { let content: String }
        let message: Message
      }
      let choices: [Choice]
    }
    return try JSONDecoder().decode(Response.self, from: data).choices.first?.message.content ?? ""
  }
  private enum ProviderError: Error { case http(Int) }

  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
  ) {
    guard message.frameInfo.isMainFrame,
      message.frameInfo.securityOrigin.host == Address.personal.host,
      message.frameInfo.securityOrigin.protocol == "https",
      let body = message.body as? [String: String], let id = body["id"], UUID(uuidString: id) != nil
    else { replyHandler(nil, "Invalid personal board request."); return }
    if body["action"] == "ready" {
      if key.isEmpty && canRestore { key = CloudAccount.load() ?? "" }
      replyHandler(!key.isEmpty, nil)
      return
    }
    if body["action"] == "endChat" {
      if review?.section == .send { review?.finish() }
      approval = ChatApproval()
      replyHandler(true, nil)
      return
    }
    if body["action"] == "configure" {
      guard let review, review.section == nil else { replyHandler(false, nil); return }
      review.show(.key, id: id) { choice in replyHandler(choice == 1, nil) }
      review.replacement = { [weak self] key in
        self?.clearSession()
        self?.canRestore = true
        self?.key = key
      }
      return
    }
    if body["action"] == "disconnect" {
      replyHandler(disconnect(), nil)
      return
    }
    if body["action"] == "cancel" {
      if review?.request == id { review?.finish() }
      pi.cancel(id)
      codex.cancel(id)
      antigravity.cancel(id)
      jobs[id]?.cancel()
      replyHandler(true, nil)
      return
    }
    if body["action"] == "checkPi" || (body["action"] == "send" && body["provider"] == "Pi") {
      approval = ChatApproval()
      pi.request(body, reply: replyHandler)
      return
    }
    guard body["action"] == "send", let prompt = body["prompt"], !prompt.isEmpty,
      let provider = body["provider"], ["On this Mac", "OpenAI", "ChatGPT via Codex", "Google Antigravity"].contains(provider),
      jobs[id] == nil, jobs.count < 4, prompt.utf8.count <= 100_000
    else { replyHandler(nil, "Shorten the request or finish another agent session first."); return }
    if provider != "On this Mac" {
      let thread = body["thread"].flatMap(UUID.init(uuidString:))
      let context = body["context"] ?? ""
      guard prompt.hasPrefix(context) else { replyHandler(nil, "Review your message again."); return }
      let scope = provider + "\n" + context
      if context.isEmpty || thread.map({ approval.covers($0, context: scope) }) != true {
        approval = ChatApproval()
        guard let review, review.section == nil else {
          replyHandler(["status": "cancelled"], nil)
          return
        }
        review.show(.send, title: provider, detail: prompt, id: id, follow: thread != nil && !context.isEmpty) { [weak self] choice in
          guard choice != 0, let self else {
            replyHandler(["status": "cancelled"], nil)
            return
          }
          if choice == 2, let thread { self.approval.allow(thread, context: scope) }
          self.start(id, provider, prompt, replyHandler)
        }
        #if DEBUG
        if CommandLine.arguments.contains("--verify-ai") { review.finish() }
        #endif
        return
      }
    } else {
      approval = ChatApproval()
    }
    start(id, provider, prompt, replyHandler)
  }

  private func start(_ id: String, _ provider: String, _ prompt: String,
    _ replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
  ) {
    guard jobs[id] == nil, jobs.count < 4 else { replyHandler(nil, "Finish another agent session first."); return }
    if provider == "ChatGPT via Codex" {
      codex.request(["id": id, "prompt": prompt], reply: replyHandler)
      return
    }
    if provider == "Google Antigravity" {
      antigravity.request(["id": id, "prompt": prompt], reply: replyHandler)
      return
    }
    if provider == "OpenAI" {
      if key.isEmpty && canRestore { key = CloudAccount.load() ?? "" }
      guard !key.isEmpty else {
        approval = ChatApproval()
        replyHandler(nil, "Set up OpenAI in Settings → AI providers before sending.")
        return
      }
    } else {
      approval = ChatApproval()
    }
    if CloudRehearsal.id != nil { exit(38) }
    let job = Task<String, Error> { [key] in
      try Task.checkCancellation()
      if provider == "OpenAI" { return try await Self.cloud(prompt, key: key) }
      #if canImport(FoundationModels)
        if #available(macOS 26, *), Self.onDevice {
          let session = LanguageModelSession(instructions: Self.instructions)
          return try await session.respond(to: prompt).content
        }
      #endif
      throw URLError(.resourceUnavailable)
    }
    if provider == "OpenAI" { cloudJobs.insert(id) }
    jobs[id] = job
    Task {
      defer {
        // A replacement page may already be using this request ID.
        if jobs[id] == job {
          jobs[id] = nil
          cloudJobs.remove(id)
        }
      }
      let result = await job.result
      if job.isCancelled { replyHandler(["status": "cancelled"], nil); return }
      switch result {
      case .success(let text) where !text.isEmpty:
        replyHandler(["status": "completed", "reply": text], nil)
      case .failure(ProviderError.http(let code)):
        replyHandler(nil, "OpenAI returned HTTP \(code). Check your API key, model access and billing.")
      default:
        replyHandler(nil, provider == "OpenAI" ? "Couldn’t get a reply from OpenAI. Check your connection." : "The on-device model couldn’t reply. Check Apple Intelligence or try a shorter task chat.")
      }
    }
  }
}
