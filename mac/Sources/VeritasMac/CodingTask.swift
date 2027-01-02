import AppKit
import WebKit

/// A user-installed Application Script owns the provider process. Neither the web client
/// nor a restored task supplies a command, executable, repository path or test arguments.
@MainActor
final class CodingTask: NSObject, WKScriptMessageHandlerWithReply {
  private var input: FileHandle?
  private var activeAttempt: String?
  private var busy = false
  private var cancelled = false
  private let agents: [(profile: String, name: String)] = [
    ("codex-cli", "Codex CLI"),
    ("codex-sdk", "Codex SDK"),
    ("codex-app-server", "Codex app-server"),
    ("claude-code", "Claude Code"),
    ("pi-cli", "Pi (ChatGPT)"),
    ("copilot", "GitHub Copilot"),
    ("grok-build", "Grok Build"),
    ("antigravity", "Google Antigravity"),
    ("buzz-agent", "Buzz Agent CLI"),
    ("buzz-goose", "Buzz Desktop · Goose with Codex"),
    ("acp-stdio", "Custom ACP"),
    ("hermes-cli", "Hermes"),
    ("openclaw", "OpenClaw"),
  ]
  var providers: [String] { agents.map(\.profile) }
  private let tests = [
    "node": "node --test", "npm": "npm test", "swift": "swift test",
    "python": "python3 -m unittest discover",
  ]

  struct Review: Identifiable {
    let id = UUID()
    let agent, repository, revision, command, task: String
  }
  private(set) var review: Review?
  private var decision: CheckedContinuation<Bool, Never>?

  func approve(_ request: Review, in web: WKWebView? = nil) async -> Bool {
    guard decision == nil, !cancelled else { return false }
    return await withCheckedContinuation { continuation in
      decision = continuation
      review = request
      guard let web else { return }
      web.callAsyncJavaScript(AssignmentReview.present, arguments: [
        "agent": request.agent, "repository": request.repository, "revision": request.revision,
        "command": request.command, "task": request.task,
      ], in: nil, in: AssignmentReview.world) { [weak self] result in
        self?.resolve(request, approved: (try? result.get() as? Bool) == true)
      }
      dismissReview = { [weak web] in
        web?.callAsyncJavaScript("globalThis.dismissAssignment?.()", arguments: [:],
          in: nil, in: AssignmentReview.world, completionHandler: nil)
      }
    }
  }

  private var dismissReview: (() -> Void)?

  func resolve(_ request: Review, approved: Bool) {
    guard review?.id == request.id, let pending = decision else { return }
    dismissReview?()
    dismissReview = nil
    decision = nil
    review = nil
    pending.resume(returning: approved)
  }

  func cancel() {
    if let review { resolve(review, approved: false) }
    cancelled = true
    try? input?.close()
    input = nil
  }

  func userContentController(
    _ controller: WKUserContentController, didReceive message: WKScriptMessage,
    replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
  ) {
    guard message.frameInfo.isMainFrame,
      message.frameInfo.securityOrigin.host == Address.personal.host,
      message.frameInfo.securityOrigin.protocol == "https",
      [0, 443].contains(message.frameInfo.securityOrigin.port),
      message.frameInfo.request.url?.path == "/",
      message.frameInfo.request.url?.query == "personal",
      let web = message.webView, let body = message.body as? [String: String]
    else {
      replyHandler(nil, "Personal Board required.")
      return
    }
    guard let attempt = body["attempt"], UUID(uuidString: attempt) != nil else {
      replyHandler(nil, "Reopen the task and try again.")
      return
    }
    if body["action"] == "cancel" {
      guard activeAttempt == attempt else {
        replyHandler(false, nil)
        return
      }
      cancel()
      replyHandler(true, nil)
      return
    }
    let checking = body["action"] == "check"
    let title = body["title"] ?? ""
    let description = body["description"] ?? ""
    guard !busy, checking || body["action"] == "run", let profile = body["profile"],
      let agent = agents.first(where: { $0.profile == profile })?.name,
      checking || !title.isEmpty,
      title.count + description.count <= 16000, let test = body["test"], let command = tests[test]
    else {
      replyHandler(nil, "Finish the active assignment or check your task.")
      return
    }
    activeAttempt = attempt
    busy = true
    cancelled = false
    Task {
      defer {
        activeAttempt = nil
        busy = false
        cancel()
      }
      let isolated = Rehearsal.codingCheck && CommandLine.arguments.contains("--isolated-action")
      let action = isolated ? "veritas-run-rehearsal" : "veritas-run"
      do {
        let dir = try FileManager.default.url(
          for: .applicationScriptsDirectory, in: .userDomainMask,
          appropriateFor: nil, create: true)
        let url = dir.appendingPathComponent(action)
        guard let script = try? NSUserUnixTask(url: url) else {
          replyHandler(
            nil,
            "Install the optional \(action) user action. See VERITAS Support → Coding agents.")
          return
        }
        let repository: String
        var revision: String?
        var bindAttempt = false
        #if DEBUG
          let fixtureFolder = ChatCodingRehearsal.active
            ? dir.appendingPathComponent("fixture-checkout", isDirectory: true) : nil
        #else
          let fixtureFolder: URL? = nil
        #endif
        if Rehearsal.codingCheck && fixtureFolder == nil {
          repository = "Disposable order-total test repository"
        } else {
          guard let folder = await chooseRepository(in: web, agent: agent, command: command,
            fixtureFolder: fixtureFolder), !cancelled else {
            replyHandler(nil, "Assignment cancelled.")
            return
          }
          repository = folder.path
          let check = try await checkSetup(script, repository, profile, test)
          guard !cancelled else { replyHandler(nil, "Setup cancelled."); return }
          if checking {
            replyHandler(check, nil)
            return
          }
          if let problem = check["problem"] { replyHandler(nil, problem); return }
          guard check["agent"] == "available" else {
            replyHandler(nil, "Check the installation and configuration for " + agent + ". No task was sent.")
            return
          }
          guard check["scratch"] != "full" else {
            replyHandler(nil, "Temporary storage is full. No task was sent.")
            return
          }
          guard check["verification"] == "available",
            let commit = check["revision"], commit.range(of: "^[0-9a-f]{40}([0-9a-f]{24})?$", options: .regularExpression) != nil
          else {
            replyHandler(nil, "Check setup for the test tool and Git revision. No task was sent.")
            return
          }
          bindAttempt = check["evidence"] == "attempt-v1"
          revision = commit
        }
        guard !checking else { replyHandler(nil, "Choose a local folder outside rehearsal."); return }
        guard let owner = web.window, !cancelled else {
          replyHandler(nil, "Assignment cancelled.")
          return
        }
        let ready = try await web.callAsyncJavaScript(
          "return beginCodingReview(attempt)",
          arguments: ["attempt": attempt], in: nil, contentWorld: .page)
        guard ready as? Bool == true, !cancelled else {
          replyHandler(nil, "Task changed. Return to Run and review the assignment again.")
          return
        }
        let request = Review(agent: agent, repository: repository,
          revision: revision ?? "Disposable test fixture", command: command,
          task: description.isEmpty ? title : title + "\n" + description)
        guard await approve(request, in: web), !cancelled, web.window === owner else {
          replyHandler(nil, "Assignment cancelled.")
          return
        }
        let current = try await web.callAsyncJavaScript(
          "return finishCodingReview(attempt)", arguments: ["attempt": attempt],
          in: nil, contentWorld: .page)
        guard current as? Bool == true, !cancelled, web.window === owner else {
          replyHandler(nil, "Task changed. Return to Run and review the assignment again.")
          return
        }
        var payload = [
          "title": title, "description": description, "profile": profile, "test": test,
          "repository": repository,
        ]
        payload["expectedRevision"] = revision
        if bindAttempt { payload["attempt"] = attempt }
        let runner = try NSUserUnixTask(url: url)
        var data = try JSONEncoder().encode(payload)
        data.append(10)
        let pipes = ActionPipes()
        input = pipes.writer
        let reader = pipes.reader
        let stream = Task.detached { () throws -> Data in
          for try await line in reader.bytes.lines {
            guard line.utf8.count < 1_500_000 else { throw CocoaError(.fileReadTooLarge) }
            let row = Data(line.utf8)
            if let status = try? JSONDecoder().decode([String: String].self, from: row)["status"] {
              await Self.progress(status, attempt: attempt, web: web)
            } else {
              return row
            }
          }
          throw CocoaError(.fileReadUnknown)
        }
        defer {
          stream.cancel()
          try? reader.close()
        }
        try await pipes.send(data, to: runner)
        let result = try await stream.value
        if cancelled {
          replyHandler(nil, "Run cancelled.")
          return
        }
        let value = try JSONSerialization.jsonObject(with: result) as? [String: Any]
        if let evidence = value?["result"] as? [String: Any],
          evidence["profile"] as? String == profile
        {
          #if VERITAS_RUST_CORE
            let bound = bindAttempt
            let reviewedRevision = revision
            let rehearsal = Rehearsal.codingCheck && fixtureFolder == nil
            let checked = await Task.detached(priority: .userInitiated) {
              RustPersonalCore.codingEvidence(reply: result, attempt: attempt, bound: bound,
                profile: profile, command: command, revision: reviewedRevision, rehearsal: rehearsal)
            }.value
            guard !cancelled, activeAttempt == attempt, web.window === owner,
              let checked,
              let verified = try JSONSerialization.jsonObject(with: checked) as? [String: Any]
            else {
              replyHandler(nil, cancelled ? "Run cancelled." : "The result did not match the reviewed assignment.")
              return
            }
            replyHandler(verified, nil)
          #else
            replyHandler(evidence, nil)
          #endif
        } else {
          replyHandler(nil, value?["error"] as? String ?? "No evidence returned.")
        }
      } catch let problem as SetupError {
        replyHandler(nil, cancelled ? "Setup cancelled." : problem.message)
      } catch {
        replyHandler(
          nil,
          cancelled
            ? "Run cancelled."
            : "Could not run \(action). Check the installed action and provider.")
      }
    }
  }

  private func chooseRepository(in web: WKWebView, agent: String, command: String,
                                fixtureFolder: URL?) async -> URL? {
    if let fixtureFolder { return fixtureFolder }
    let panel = NSOpenPanel()
    panel.title = "Choose a clean Git repository"
    panel.prompt = "Check setup"
    panel.message = """
      Check \(agent), \(command) and the selected folder with veritas-run outside the sandbox. This step sends no task text and runs no agent or tests.
      """
    panel.canChooseDirectories = true
    panel.canChooseFiles = false
    guard let window = web.window, window.attachedSheet == nil,
      await panel.beginSheetModal(for: window) == .OK else { return nil }
    return panel.url
  }

  struct SetupError: Error { let message: String }

  func checkSetup(_ script: NSUserUnixTask, _ repository: String, _ profile: String,
                          _ test: String) async throws -> [String: String] {
    var data = try JSONEncoder().encode(["operation": "check", "repository": repository,
                                         "profile": profile, "test": test])
    data.append(10)
    let pipes = ActionPipes()
    let reader = pipes.reader
    input = pipes.writer
    defer {
      try? pipes.writer.close()
      try? reader.close()
      input = nil
    }
    let fd = reader.fileDescriptor
    guard fcntl(fd, F_SETFL, O_NONBLOCK) == 0 else { throw CocoaError(.fileReadUnknown) }
    try await pipes.send(data, to: script)
    var response = Data()
    let deadline = ContinuousClock.now.advanced(by: .seconds(20))
    var bytes = [UInt8](repeating: 0, count: 4096)
    while !cancelled {
      guard ContinuousClock.now < deadline else {
        throw SetupError(message: "Setup timed out. Check Git and folder access, then try again.")
      }
      let count = Darwin.read(fd, &bytes, bytes.count)
      if count == 0 { break }
      if count < 0 {
        guard errno == EAGAIN || errno == EINTR else { throw CocoaError(.fileReadUnknown) }
        try await Task.sleep(for: .milliseconds(50))
        continue
      }
      guard response.count + count <= 4096 else { throw CocoaError(.fileReadTooLarge) }
      response.append(contentsOf: bytes.prefix(count))
      if response.contains(10) { break }
    }
    guard !cancelled else { throw SetupError(message: "Setup cancelled.") }
    guard let check = try? JSONDecoder().decode([String: [String: String]].self, from: response)["result"],
          check["protocol"] == "setup-v1", check["profile"] == profile, check["test"] == test else {
      throw SetupError(message: "Update veritas-run from the matching VERITAS release and check setup again. No task was sent.")
    }
    return check
  }

  private static func progress(_ status: String, attempt: String, web: WKWebView) async {
    _ = try? await web.callAsyncJavaScript(
      "codingProgress(status, attempt)", arguments: ["status": status, "attempt": attempt],
      in: nil, contentWorld: .page)
  }
}
