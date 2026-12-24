import Foundation

/// Private pipe to the user-installed action. The action owns all paths and
/// model settings. A new installation invalidates the previous selection.
@MainActor
final class PiReview {
  private var cancelled = false
  private var input: FileHandle?
  private var current: String?
  private var route: String?

  func cancel(_ id: String? = nil) {
    guard id == nil || id == current else { return }
    if id == nil { route = nil }
    cancelled = true
    try? input?.close()
    input = nil
  }

  func request(_ body: [String: String],
    reply: @escaping @MainActor @Sendable (Any?, String?) -> Void
  ) {
    guard current == nil, let id = body["id"] else {
      reply(nil, "Finish the current Pi request first.")
      return
    }
    let probe = body["action"] == "checkPi"
    var payload = ["action": "check"]
    if probe {
      route = nil
    } else {
      guard let route, let thread = body["thread"], UUID(uuidString: thread) != nil,
        let task = body["task"], let number = Int(task), number > 0,
        let prompt = body["prompt"], !prompt.isEmpty, prompt.utf16.count <= 16000
      else {
        reply(nil, "Check Pi in Settings → Personal and keep your task review under 16,000 characters.")
        return
      }
      payload = ["action": "review", "route": route, "session": thread,
                 "attempt": id, "task": task, "prompt": prompt]
    }
    cancelled = false
    current = id
    Task {
      defer { cancel(id); current = nil }
      guard !cancelled else { reply(["status":"cancelled"],nil); return }
      do {
        let dir = try FileManager.default.url(for: .applicationScriptsDirectory,
          in: .userDomainMask, appropriateFor: nil, create: false)
        let script = try NSUserUnixTask(url: dir.appendingPathComponent(
          Rehearsal.active ? "veritas-pi-rehearsal" : "veritas-pi"))
        let incoming = Pipe()
        let outgoing = Pipe()
        script.standardInput = incoming.fileHandleForReading
        script.standardOutput = outgoing.fileHandleForWriting
        let writer = incoming.fileHandleForWriting
        input = writer
        var data = try JSONEncoder().encode(payload)
        data.append(10)
        let reader = outgoing.fileHandleForReading
        let stream = Task.detached { () throws -> [String:String] in
          for try await line in reader.bytes.lines {
            guard line.utf8.count < 500_000 else { throw CocoaError(.fileReadTooLarge) }
            return try JSONDecoder().decode([String:String].self, from: Data(line.utf8))
          }
          throw CocoaError(.fileReadUnknown)
        }
        defer { stream.cancel(); try? reader.close() }
        Task {
          defer { try? outgoing.fileHandleForWriting.close() }
          try? await script.execute(withArguments: [])
        }
        try await Task.detached { try writer.write(contentsOf: data) }.value
        let result = try await stream.value
        guard input != nil else { reply(["status":"cancelled"],nil); return }
        if probe, let model = result["model"], let token = result["route"],
          UUID(uuidString: token) != nil, !model.isEmpty, model.count <= 160 {
          route = token
          reply(model,nil)
        } else if !probe, let text = result["reply"], !text.isEmpty {
          reply(["status":"completed","reply":text],nil)
        } else {
          reply(nil, "Check the Pi installation, review checkout and local model in Settings → Personal.")
        }
      } catch {
        if cancelled { reply(["status":"cancelled"],nil) }
        else { reply(nil, "Install or update the veritas-pi user action and check Pi again.") }
      }
    }
  }
}
