#if VERITAS_RUST_CORE
  import CVeritasCore
  import Foundation
  import WebKit

  @MainActor
  final class RustPersonalCore: NSObject, WKScriptMessageHandlerWithReply {
    private typealias Reply = @MainActor @Sendable (Any?, String?) -> Void
    private static let handler = "veritasCore"
    private nonisolated static let limit = 8 * 1024 * 1024
    private nonisolated static let cancelled = #"{"version":1,"ok":false,"error":{"status":409,"message":"This personal board page was closed."}}"#
    private nonisolated static let unavailable = #"{"version":1,"ok":false,"error":{"status":503,"message":"The personal board engine is unavailable."}}"#
    private nonisolated static let tooLarge = #"{"version":1,"ok":false,"error":{"status":413,"message":"The personal board request is too large."}}"#

    private var inflight = 0
    private var pending: [UUID: Reply] = [:]
    #if DEBUG
      private(set) var graphChecks = 0
    #endif

    func install(_ controller: WKUserContentController) {
      controller.addScriptMessageHandler(self, contentWorld: .page, name: Self.handler)
    }

    func reset() {
      let replies = pending
      pending.removeAll(keepingCapacity: true)
      for reply in replies.values { reply(Self.cancelled, nil) }
    }

    func userContentController(
      _ controller: WKUserContentController, didReceive message: WKScriptMessage,
      replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void
    ) {
      let frame = message.frameInfo
      let origin = frame.securityOrigin
      guard message.name == Self.handler, frame.isMainFrame,
        origin.protocol == "https", origin.host == "personal.veritas.invalid",
        origin.port == 0 || origin.port == 443,
        frame.request.url?.path == "/", frame.request.url?.query == "personal"
      else {
        replyHandler(nil, "Personal Board required.")
        return
      }
      guard let request = message.body as? String, !request.isEmpty else {
        replyHandler(nil, "Check the personal board request.")
        return
      }
      guard request.utf8.count <= Self.limit else {
        replyHandler(Self.tooLarge, nil)
        return
      }
      guard inflight < 4 else {
        replyHandler(Self.unavailable, nil)
        return
      }
      let packet = Data(request.utf8)
      #if DEBUG
        let isGraph = (try? JSONSerialization.jsonObject(with: packet) as? [String: Any])?["action"]
          as? String == "board.links"
      #endif
      let key = UUID()
      pending[key] = replyHandler
      inflight += 1
      let operation = Task.detached(priority: .userInitiated) {
        Self.dispatch(packet)
      }
      Task { [weak self] in
        let response = await operation.value
        guard let self else { return }
        inflight -= 1
        #if DEBUG
          if isGraph, pending[key] != nil { graphChecks += 1 }
        #endif
        pending.removeValue(forKey: key)?(response, nil)
      }
    }

    /// Only the application supplies the reviewed parameters. Return the
    /// allowlisted evidence fields to the page after checking the action reply.
    nonisolated static func codingEvidence(
      reply: Data, attempt: String, bound: Bool, profile: String, command: String,
      revision: String?, rehearsal: Bool
    ) -> Data? {
      guard let text = String(data: reply, encoding: .utf8) else { return nil }
      var review: [String: Any] = [
        "version": 1, "action": "coding.evidence", "attempt": attempt, "bound": bound,
        "profile": profile, "command": command, "rehearsal": rehearsal, "reply": text,
      ]
      review["revision"] = revision
      guard let packet = try? JSONSerialization.data(withJSONObject: review),
        packet.count <= limit else { return nil }
      let response = Data(dispatch(packet).utf8)
      guard let parsed = try? JSONSerialization.jsonObject(with: response) as? [String: Any],
        parsed["ok"] as? Bool == true, let evidence = parsed["result"] as? [String: Any]
      else { return nil }
      return try? JSONSerialization.data(withJSONObject: evidence)
    }

    private nonisolated static func dispatch(_ packet: Data) -> String {
      guard vk_core_bridge_version() == 1 else { return unavailable }
      return packet.withUnsafeBytes { buffer in
        let input = buffer.bindMemory(to: UInt8.self)
        let result = vk_core_call_v1(input.baseAddress, input.count)
        guard result.code == 0, let bytes = result.data else { return unavailable }
        defer { vk_core_free_v1(bytes, result.len) }
        guard result.len > 0, result.len <= limit else { return unavailable }
        let resultBytes = UnsafeBufferPointer(start: bytes, count: result.len)
        return String(bytes: resultBytes, encoding: .utf8) ?? unavailable
      }
    }
  }
#endif
