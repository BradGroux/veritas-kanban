// Exercise approval and setup without an interactive folder picker.
import Foundation

enum Address { static let personal = URL(string: "https://personal.veritas.invalid/")! }
enum Rehearsal { static let codingCheck = false }

@main @MainActor
struct VerifySetup {
  static func main() async throws {
    #if VERITAS_RUST_CORE
      let attempt = UUID().uuidString
      let revision = String(repeating: "a", count: 40)
      func verify(_ returned: String, _ command: String, _ commit: String) throws -> Data? {
        let reply = try JSONSerialization.data(withJSONObject: ["result": [
          "attempt": returned, "profile": "codex-sdk", "revision": commit, "command": command,
          "diff": "diff --git a/example b/example\n", "exit": 1, "log": "Test failed",
        ]])
        return RustPersonalCore.codingEvidence(reply: reply, attempt: attempt, bound: true,
          profile: "codex-sdk", command: "node --test", revision: revision, rehearsal: false)
      }
      let accepted = try verify(attempt, "node --test", revision)
      let otherAttempt = try verify(UUID().uuidString, "node --test", revision)
      let otherTest = try verify(attempt, "npm test", revision)
      let otherRevision = try verify(attempt, "node --test", String(repeating: "c", count: 40))
      precondition(accepted != nil && otherAttempt == nil && otherTest == nil && otherRevision == nil)
    #endif
    let approval = CodingTask()
    let request = CodingTask.Review(agent: "Custom ACP", repository: "Fixture",
      revision: "test", command: "node --test", task: "Fix order total")
    let other = CodingTask.Review(agent: "Codex CLI", repository: "Other",
      revision: "other", command: "node --test", task: "Other task")
    Task { @MainActor in
      precondition(approval.review?.id == request.id)
      approval.resolve(other, approved: true)
      precondition(approval.review?.id == request.id)
      approval.resolve(request, approved: true)
      approval.resolve(request, approved: false)
    }
    let approved = await approval.approve(request)
    precondition(approved && approval.review == nil)
    Task { @MainActor in approval.cancel() }
    let cancelledReview = await approval.approve(other)
    precondition(!cancelledReview && approval.review == nil)
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: folder) }

    func check(_ body: String, cancel: Bool = false) async throws -> String {
      let file = folder.appendingPathComponent(UUID().uuidString)
      let request = file.appendingPathExtension("json")
      let script = "#!/bin/sh\nIFS= read -r line\nprintf '%s' \"$line\" > \"$0.json\"\n" + body + "\n"
      try script.write(to: file, atomically: true, encoding: .utf8)
      try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: file.path)
      let task = CodingTask()
      if cancel {
        Task { try? await Task.sleep(for: .milliseconds(300)); task.cancel() }
      }
      let status: String
      do {
        let reply = try await task.checkSetup(NSUserUnixTask(url: file), folder.path, "copilot", "node")
        status = reply["protocol"] ?? ""
      } catch let failure as CodingTask.SetupError {
        status = failure.message
      }
      let sent = try JSONDecoder().decode([String:String].self, from: Data(contentsOf: request))
      precondition(sent == ["operation":"check", "profile":"copilot", "test":"node", "repository":folder.path])
      return status
    }

    let ok = #"echo '{"result":{"protocol":"setup-v1","profile":"copilot","test":"node"}}'"#
    let ready = try await check(ok)
    precondition(ready == "setup-v1")
    let stale = try await check(ok.replacingOccurrences(of: "copilot", with: "codex-cli"))
    precondition(stale.hasPrefix("Update veritas-run"))
    let old = try await check("echo '{}'")
    precondition(old.hasPrefix("Update veritas-run"))
    let cancelled = try await check("cat >/dev/null", cancel: true)
    precondition(cancelled == "Setup cancelled.")
    let timeout = try await check("cat >/dev/null")
    precondition(timeout.hasPrefix("Setup timed out"))
    print("Setup payload, matching response, incompatible action, wrong profile, cancellation and timeout passed.")
  }
}
