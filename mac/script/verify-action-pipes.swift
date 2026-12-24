// Compile with Sources/VeritasMac/ActionPipes.swift. No agent or credentials required.
import Foundation

@main @MainActor
struct VerifyActionPipes {
  static func main() async throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    defer { try? FileManager.default.removeItem(at: folder) }

    func action(_ name: String, _ body: String) throws -> NSUserUnixTask {
      let url = folder.appendingPathComponent(name)
      try ("#!/bin/sh\n" + body + "\n").write(to: url, atomically: true, encoding: .utf8)
      try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: url.path)
      return try NSUserUnixTask(url: url)
    }

    // Larger than a pipe buffer, but within the assignment character limit.
    let data = Data((String(repeating: "👩🏽‍💻", count: 15_900) + "\n").utf8)
    let early = try action("early", "exit 1")
    do {
      try await ActionPipes().send(data, to: early)
      fatalError("Action accepted a full request without reading it")
    } catch {
      guard (error as NSError).code == CocoaError.fileWriteUnknown.rawValue
        || (error as NSError).code == Int(EPIPE)
      else { throw error }
    }

    let slow = try action("slow", "sleep 1\ncat")
    let pipes = ActionPipes()
    let reader = pipes.reader
    let output = Task.detached { try reader.readToEnd() }
    var responsive = false
    let heartbeat = Task {
      try await Task.sleep(for: .milliseconds(100))
      responsive = true
    }
    try await pipes.send(data, to: slow)
    precondition(responsive, "Main actor blocked on input")
    try pipes.writer.close()
    let echoed = try await output.value
    precondition(echoed == data, "Request changed")
    try await heartbeat.value
    print("Early exit, main actor responsiveness and full request passed.")
  }
}
