import AppKit

struct PublicRelease: Decodable, Equatable {
  let id: Int
  let tag_name: String
  let draft: Bool
  let prerelease: Bool
  let updated_at: String

  var identity: String { "direct/\(id)/\(tag_name)/\(updated_at)" }

  func newer(than installed: String) -> Bool {
    func parts(_ text: String) -> [Int]? {
      let fields = text.split(separator: ".", omittingEmptySubsequences: false)
      let numbers = fields.compactMap { Int($0) }
      guard numbers.count == 3, numbers.allSatisfy({ $0 >= 0 }),
        numbers.map(String.init).joined(separator: ".") == text else { return nil }
      return numbers
    }
    guard !draft, !prerelease, tag_name.first == "v", let version = parts(String(tag_name.dropFirst())),
      let local = parts(installed) else { return false }
    return local.lexicographicallyPrecedes(version)
  }

  func recommend(channel: String, installed: String, declined: String?) -> Bool {
    channel == "direct" && identity != declined && newer(than: installed)
  }
}

@MainActor
enum UpdateCheck {
  static let channel = Bundle.main.object(forInfoDictionaryKey: "VeritasChannel") as? String
  static let key = "declinedDirectRelease"
  static var checking = false

  static func openStore() {
    guard channel == "store", let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.apple.AppStore") else { return }
    NSWorkspace.shared.open(url)
  }

  // Only the opt-in direct channel command calls this endpoint. Never cache a recommendation.
  static func latest() async throws -> PublicRelease {
    let url = URL(string: "https://api.github.com/repos/BradGroux/veritas-kanban/releases/latest")!
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForResource = 15
    config.urlCache = nil
    config.urlCredentialStorage = nil
    config.httpCookieStorage = nil
    let session = URLSession(configuration: config)
    defer { session.finishTasksAndInvalidate() }
    let (data, reply) = try await session.data(from: url)
    guard reply.url == url, (reply as? HTTPURLResponse)?.statusCode == 200 else {
      throw URLError(.badServerResponse)
    }
    return try JSONDecoder().decode(PublicRelease.self, from: data)
  }

  static func message(_ title: String, _ detail: String) {
    let alert = NSAlert()
    alert.messageText = title
    alert.informativeText = detail
    alert.runModal()
  }

  static func check() async {
    guard channel == "direct", !checking,
      let installed = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    else { return }
    await review(channel: channel, installed: installed, defaults: .standard, fetch: latest,
      prompt: ask, notify: message, open: { NSWorkspace.shared.open($0) })
  }

  static func ask(_ release: PublicRelease, _ installed: String) -> NSApplication.ModalResponse {
    let alert = NSAlert()
    alert.messageText = "VERITAS \(release.tag_name) is available"
    alert.informativeText = "You have \(installed). Review the release on GitHub and back up your board before upgrading."
    alert.addButton(withTitle: "View on GitHub")
    alert.addButton(withTitle: "Later")
    alert.addButton(withTitle: "Skip This Release")
    return alert.runModal()
  }

  static func review(channel: String?, installed: String, defaults: UserDefaults,
    fetch: @MainActor () async throws -> PublicRelease,
    prompt: (PublicRelease, String) -> NSApplication.ModalResponse,
    notify: (String, String) -> Void, open: (URL) -> Void) async {
    guard channel == "direct", !checking else { return }
    checking = true
    defer { checking = false }
    do {
      let release = try await fetch()
      guard release.recommend(channel: "direct", installed: installed, declined: defaults.string(forKey: key)) else {
        notify("VERITAS \(installed)", "No new update to review.")
        return
      }
      switch prompt(release, installed) {
      case .alertFirstButtonReturn:
        guard try await fetch() == release else {
          notify("The release changed", "Check again to review the latest version.")
          return
        }
        open(URL(string: "https://github.com/BradGroux/veritas-kanban/releases/tag/\(release.tag_name)")!)
      case .alertThirdButtonReturn: defaults.set(release.identity, forKey: key)
      default: break
      }
    } catch {
      notify("Couldn’t check GitHub", "Try again when you’re online. You can keep working on your board.")
    }
  }
}
