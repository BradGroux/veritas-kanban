import AppKit
import Security

@MainActor
enum CloudAccount {
  private static let rehearsalID: UUID? = {
    let args = ProcessInfo.processInfo.arguments
    guard args.count == 4, args[1] == "--verify-keychain" else { return nil }
    return UUID(uuidString: args[2])
  }()
  private static let service: String = {
    if CloudRehearsal.live {
      return "io.digitalmeld.veritas.mac.openai.live." + UUID().uuidString
    }
    if let id = rehearsalID ?? CloudRehearsal.id {
      return "io.digitalmeld.veritas.mac.openai.restart." + id.uuidString
    }
    if Rehearsal.active {
      return "io.digitalmeld.veritas.mac.openai.rehearsal." + UUID().uuidString
    }
    #if DEBUG
      return ProcessInfo.processInfo.arguments.contains("--verify-ai")
        ? "io.digitalmeld.veritas.mac.openai.test." + UUID().uuidString
        : "io.digitalmeld.veritas.mac.openai.debug"
    #else
      return "io.digitalmeld.veritas.mac.openai"
    #endif
  }()

  // Separate app launches. No production account or network access.
  static func verifyRestart() -> Bool {
    guard let id = rehearsalID else { return false }
    // A locked or inaccessible Keychain cannot prove that removal worked.
    func absent() -> Bool {
      SecItemCopyMatching(query as CFDictionary, nil) == errSecItemNotFound
    }
    let marker = "fictional-" + id.uuidString
    switch ProcessInfo.processInfo.arguments[3] {
    case "reload": return absent() && PersonalAgent.verifyPageReload() && absent()
    case "remember": return absent() && store(marker)
    case "replace": return load() == marker && store(marker + "-replacement")
    case "disconnect": return load() == marker + "-replacement" && PersonalAgent().disconnect()
    case "empty": return absent()
    case "cleanup": return store(nil)
    default: return false
    }
  }

  #if DEBUG
  static func verifyStorage() -> Bool {
    guard ProcessInfo.processInfo.arguments.contains("--verify-ai"), load() == nil else { return false }
    let first = UUID().uuidString
    let second = UUID().uuidString
    defer { _ = store(nil) }
    return store(first) && load() == first && store(second) && load() == second
      && store(nil) && load() == nil
  }
  #endif
  private static let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: service,
    kSecAttrAccount as String: "Personal Board",
    kSecAttrSynchronizable as String: false,
  ]

  static func load() -> String? {
    var request = query
    request[kSecReturnData as String] = true
    var result: CFTypeRef?
    guard SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess,
          let bytes = result as? Data else { return nil }
    return String(data: bytes, encoding: .utf8)
  }

  static func store(_ value: String?) -> Bool {
    let status: OSStatus
    if let value {
      let data = [kSecValueData as String: Data(value.utf8)]
      let update = SecItemUpdate(query as CFDictionary, data as CFDictionary)
      status = update == errSecItemNotFound
        ? SecItemAdd(query.merging(data) { _, new in new } as CFDictionary, nil) : update
    } else {
      status = SecItemDelete(query as CFDictionary)
    }
    if status == errSecSuccess || (value == nil && status == errSecItemNotFound) { return true }
    return false
  }
}

struct ChatApproval {
  private var thread: UUID?
  private var context = ""
  mutating func allow(_ id: UUID, context: String) {
    thread = id
    self.context = context
  }
  func covers(_ id: UUID, context: String) -> Bool {
    thread == id && !context.isEmpty && self.context == context
  }
}
