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
  private var key = ""
  private var jobs: [String: Task<String, Error>] = [:]
  private var cloudJobs = Set<String>()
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

  func disconnect() {
    key = ""
    for id in cloudJobs { jobs[id]?.cancel() }
  }

  func reset() {
    key = ""
    for job in jobs.values { job.cancel() }
    jobs.removeAll()
    cloudJobs.removeAll()
  }

  private func approve(_ prompt: String) -> Bool {
    guard !reviewing else { return false }
    reviewing = true
    defer { reviewing = false }
    let alert = NSAlert()
    alert.messageText = "Send this request to OpenAI?"
    alert.informativeText = "Review the board details and chat below. Your OpenAI API account may be charged. The key stays in memory until you disconnect or quit."
    let preview = NSScrollView(frame: NSRect(x: 0, y: 0, width: 440, height: 190))
    preview.hasVerticalScroller = true
    let text = NSTextView(frame: preview.bounds)
    text.isEditable = false
    text.isVerticallyResizable = true
    text.string = prompt
    preview.documentView = text
    let field = NSSecureTextField()
    field.placeholderString = key.isEmpty ? "OpenAI API key" : "Using saved key for this session. Enter a new key to replace it."
    let box = NSStackView(views: [preview, field])
    box.orientation = .vertical
    box.frame = NSRect(x: 0, y: 0, width: 440, height: 226)
    field.widthAnchor.constraint(equalToConstant: 440).isActive = true
    preview.heightAnchor.constraint(equalToConstant: 190).isActive = true
    preview.widthAnchor.constraint(equalToConstant: 440).isActive = true
    alert.accessoryView = box
    alert.addButton(withTitle: "Cancel")
    alert.addButton(withTitle: "Send to OpenAI")
    alert.window.initialFirstResponder = field
    #if DEBUG
      if ProcessInfo.processInfo.arguments.contains("--verify-ai") {
        DispatchQueue.main.async { alert.buttons[0].performClick(nil) }
      }
    #endif
    guard alert.runModal() == .alertSecondButtonReturn else { return false }
    let entered = field.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
    if !entered.isEmpty { key = entered }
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
    if body["action"] == "cancel" {
      jobs[id]?.cancel()
      replyHandler(true, nil)
      return
    }
    guard body["action"] == "send", let prompt = body["prompt"], !prompt.isEmpty,
      let provider = body["provider"], ["On this Mac", "OpenAI"].contains(provider),
      jobs[id] == nil, jobs.count < 4, prompt.utf8.count <= 100_000
    else { replyHandler(nil, "Shorten the request or finish another agent session first."); return }
    if provider == "OpenAI" {
      guard approve(prompt) else { replyHandler(["status": "cancelled"], nil); return }
      guard !key.isEmpty else { replyHandler(nil, "Enter an OpenAI API key to send a request."); return }
    }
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
