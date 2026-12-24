import Darwin
import Foundation

/// Keep stdin open after sending the request. Closing it signals cancellation.
@MainActor
final class ActionPipes {
  private let incoming = Pipe()
  private let outgoing = Pipe()
  var writer: FileHandle { incoming.fileHandleForWriting }
  var reader: FileHandle { outgoing.fileHandleForReading }

  func send(_ data: Data, to script: NSUserUnixTask) async throws {
    // An action can quit before consuming the request. Report EPIPE to the
    // caller instead of terminating VERITAS. Only change this pipe descriptor.
    let handle = writer
    guard fcntl(handle.fileDescriptor, F_SETNOSIGPIPE, 1) == 0 else {
      throw CocoaError(.fileWriteUnknown)
    }
    script.standardInput = incoming.fileHandleForReading
    script.standardOutput = outgoing.fileHandleForWriting
    Task {
      defer {
        try? incoming.fileHandleForReading.close()
        try? outgoing.fileHandleForWriting.close()
      }
      try? await script.execute(withArguments: [])
    }
    // A slow reader can fill the pipe. Keep the main actor available to cancel.
    try await Task.detached { try handle.write(contentsOf: data) }.value
  }
}
