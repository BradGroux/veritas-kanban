import AppKit
import WebKit

/// A user-installed Application Script owns the provider process. Neither the web client
/// nor a restored task supplies a command, executable, repository path or test arguments.
@MainActor
final class CodingTask: NSObject, WKScriptMessageHandlerWithReply {
  private var input: FileHandle?
  private var busy = false
  private var cancelled = false
  private let providers = [
    "codex-cli", "codex-sdk", "codex-app-server", "claude-code", "copilot",
    "grok-build", "buzz-agent", "buzz-goose", "acp-stdio", "hermes-cli", "openclaw",
  ]
  private let tests = [
    "node": "node --test", "npm": "npm test", "swift": "swift test",
    "python": "python3 -m unittest discover",
  ]

  func cancel() {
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
      let web = message.webView, let body = message.body as? [String: String]
    else {
      replyHandler(nil, "Personal Board required.")
      return
    }
    if body["action"] == "cancel" {
      cancel()
      replyHandler(true, nil)
      return
    }
    guard !busy, body["action"] == "run", let profile = body["profile"],
      providers.contains(profile),
      let title = body["title"], let description = body["description"],
      title.count + description.count <= 16000, let test = body["test"], let command = tests[test]
    else {
      replyHandler(nil, "Finish the active assignment or check your task.")
      return
    }
    busy = true
    cancelled = false
    Task {
      defer {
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
        if Rehearsal.codingCheck {
          repository = "Disposable order-total test repository"
        } else {
          let panel = NSOpenPanel()
          panel.title = "Choose a clean Git repository"
          panel.prompt = "Review assignment"
          panel.canChooseDirectories = true
          panel.canChooseFiles = false
          guard panel.runModal() == .OK, let folder = panel.url else {
            replyHandler(nil, "Assignment cancelled.")
            return
          }
          repository = folder.path
        }
        let alert = NSAlert()
        alert.messageText = "Assign to " + profile + "?"
        alert.informativeText = """
          Repository: \(repository)
          Check: \(command)

          Your installed user action runs outside the app sandbox. Only use trusted repositories and agents. The provider can read code and the task below. Tests run code with your account permissions. Changes stay in a separate checkout for review. Provider charges may apply.
          """
        let preview = NSScrollView(frame: NSRect(x: 0, y: 0, width: 420, height: 130))
        preview.hasVerticalScroller = true
        let text = NSTextView(frame: preview.bounds)
        text.isEditable = false
        text.string = title + "\n" + description
        preview.documentView = text
        alert.accessoryView = preview
        alert.addButton(withTitle: "Cancel")
        alert.addButton(withTitle: "Assign and run")
        guard alert.runModal() == .alertSecondButtonReturn, !cancelled else {
          replyHandler(nil, "Assignment cancelled.")
          return
        }
        let payload = [
          "title": title, "description": description, "profile": profile, "test": test,
          "repository": repository,
        ]
        var data = try JSONEncoder().encode(payload)
        data.append(10)
        let incoming = Pipe()
        let outgoing = Pipe()
        script.standardInput = incoming.fileHandleForReading
        script.standardOutput = outgoing.fileHandleForWriting
        input = incoming.fileHandleForWriting
        let reader = outgoing.fileHandleForReading
        let stream = Task.detached { () throws -> Data in
          for try await line in reader.bytes.lines {
            guard line.utf8.count < 1_500_000 else { throw CocoaError(.fileReadTooLarge) }
            let row = Data(line.utf8)
            if let status = try? JSONDecoder().decode([String: String].self, from: row)["status"] {
              await Self.progress(status, web: web)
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
        script.execute(withArguments: []) { _ in
          try? outgoing.fileHandleForWriting.close()
        }
        try input?.write(contentsOf: data)
        let result = try await stream.value
        if cancelled {
          replyHandler(nil, "Run cancelled.")
          return
        }
        let value = try JSONSerialization.jsonObject(with: result) as? [String: Any]
        if let evidence = value?["result"] as? [String: Any],
          evidence["profile"] as? String == profile
        {
          replyHandler(evidence, nil)
        } else {
          replyHandler(nil, value?["error"] as? String ?? "No evidence returned.")
        }
      } catch {
        replyHandler(
          nil,
          cancelled
            ? "Run cancelled."
            : "Could not run \(action). Check the installed action and provider.")
      }
    }
  }

  private static func progress(_ status: String, web: WKWebView) async {
    _ = try? await web.callAsyncJavaScript(
      "codingProgress(status)", arguments: ["status": status],
      in: nil, contentWorld: .page)
  }
}
