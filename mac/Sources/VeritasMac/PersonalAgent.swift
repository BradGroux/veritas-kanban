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
  private let pi = PiReview()
  private var reviewing = false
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
    return CloudAccount.store(nil)
  }

  func reset(clearSessionKey: Bool) {
    pi.cancel()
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
    agent.key = marker
    agent.approval.allow(thread, context: "fictional task")
    agent.reset(clearSessionKey: false)
    guard agent.key == marker, !agent.approval.covers(thread, context: "fictional task") else {
      return false
    }
    agent.reset(clearSessionKey: true)
    return agent.key.isEmpty
  }

  private func approve(_ prompt: String, thread: UUID?, context: String) -> Bool {
    guard !reviewing else { return false }
    reviewing = true
    defer { reviewing = false }
    let alert = NSAlert()
    alert.messageText = "Send this request to OpenAI?"
    alert.informativeText = "Review the board details and chat below. Your OpenAI API account may be charged. Changes to shared task details or skill instructions require another review."
    let preview = NSScrollView(frame: NSRect(x: 0, y: 0, width: 440, height: 190))
    preview.hasVerticalScroller = true
    let text = NSTextView(frame: preview.bounds)
    text.isEditable = false
    text.isVerticallyResizable = true
    text.string = prompt
    preview.documentView = text
    let follow = NSButton(checkboxWithTitle: "Allow follow-ups in this chat until I close it", target: nil, action: nil)
    follow.isEnabled = thread != nil && !context.isEmpty
    let box = NSStackView(views: [preview, follow])
    box.orientation = .vertical
    box.alignment = .leading
    box.frame = NSRect(x: 0, y: 0, width: 440, height: 226)
    preview.heightAnchor.constraint(equalToConstant: 190).isActive = true
    preview.widthAnchor.constraint(equalToConstant: 440).isActive = true
    alert.accessoryView = box
    alert.addButton(withTitle: "Cancel")
    alert.addButton(withTitle: "Send to OpenAI")
    CloudRehearsal.cancel(alert, text, follow)
    #if DEBUG
      if ProcessInfo.processInfo.arguments.contains("--verify-ai") {
        DispatchQueue.main.async { alert.buttons[0].performClick(nil) }
      }
    #endif
    guard alert.runModal() == .alertSecondButtonReturn else { return false }
    if follow.state == .on, let thread { approval.allow(thread, context: context) }
    return true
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
      approval = ChatApproval()
      replyHandler(true, nil)
      return
    }
    if body["action"] == "configure" {
      guard !reviewing else { replyHandler(false, nil); return }
      reviewing = true
      defer { reviewing = false }
      guard let replacement = CloudAccount.configure() else { replyHandler(false, nil); return }
      clearSession()
      canRestore = true
      key = replacement
      replyHandler(true, nil)
      return
    }
    if body["action"] == "disconnect" {
      replyHandler(disconnect(), nil)
      return
    }
    if body["action"] == "cancel" {
      pi.cancel(id)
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
      let provider = body["provider"], ["On this Mac", "OpenAI"].contains(provider),
      jobs[id] == nil, jobs.count < 4, prompt.utf8.count <= 100_000
    else { replyHandler(nil, "Shorten the request or finish another agent session first."); return }
    if provider == "OpenAI" {
      let thread = body["thread"].flatMap(UUID.init(uuidString:))
      let context = body["context"] ?? ""
      guard prompt.hasPrefix(context) else { replyHandler(nil, "Review your message again."); return }
      if thread.map({ approval.covers($0, context: context) }) != true {
        approval = ChatApproval()
        guard approve(prompt, thread: thread, context: context) else {
          replyHandler(["status": "cancelled"], nil)
          return
        }
      }
      if key.isEmpty && canRestore { key = CloudAccount.load() ?? "" }
      guard !key.isEmpty else {
        approval = ChatApproval()
        replyHandler(nil, "Set up OpenAI in Settings → Personal before sending.")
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
      defer { jobs[id] = nil; cloudJobs.remove(id) }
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
