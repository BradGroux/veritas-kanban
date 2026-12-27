import AppKit
@main
struct UpdateTests {
  @MainActor static func main() async {
    func candidate(_ tag: String, draft: Bool = false, beta: Bool = false) -> PublicRelease {
      PublicRelease(id: 1, tag_name: tag, draft: draft, prerelease: beta, updated_at: "1")
    }
    let latest = candidate("v7.0.10")
    let skipped = latest.identity
    precondition(latest.recommend(channel: "direct", installed: "7.0.9", declined: nil))
    precondition(!latest.recommend(channel: "store", installed: "7.0.9", declined: nil))
    precondition(!latest.recommend(channel: "direct", installed: "7.0.9", declined: skipped))
    precondition(candidate("v7.0.11").recommend(channel: "direct", installed: "7.0.9", declined: skipped))
    for release in [candidate("v7.0.11", draft: true), candidate("v7.0.11", beta: true),
      candidate("v7.0.11-rc"), candidate("v7.0.8"), candidate("v7.0.9"), candidate("v8.0.0/other")] {
      precondition(!release.newer(than: "7.0.9"))
    }

    let suite = "veritas.tests." + UUID().uuidString
    let defaults = UserDefaults(suiteName: suite)!
    defer { defaults.removePersistentDomain(forName: suite) }
    defaults.set(false, forKey: "automation")
    defaults.set("draft", forKey: "interruption")
    var opened = [URL]()
    var messages = [String]()
    var prompts = 0
    @MainActor func run(_ responses: [PublicRelease?], channel: String = "direct",
      choice: NSApplication.ModalResponse = .alertFirstButtonReturn) async {
      var queue = responses
      await UpdateCheck.review(channel: channel, installed: "7.0.9", defaults: defaults, fetch: {
        guard let next = queue.removeFirst() else { throw URLError(.notConnectedToInternet) }
        return next
      }, prompt: { _,_ in prompts += 1; return choice },
        notify: { title,_ in messages.append(title) }, open: { opened.append($0) })
      precondition(queue.isEmpty && !UpdateCheck.checking)
    }
    await run([], channel: "store")
    await run([nil])
    precondition(prompts == 0 && messages.count == 1)
    await run([latest, nil])
    await run([latest, candidate("v7.0.10", draft: true)])
    await run([latest, candidate("v7.0.11")])
    precondition(prompts == 3 && messages.count == 4 && opened.isEmpty)
    await run([latest], choice: .alertThirdButtonReturn)
    await run([latest])
    precondition(prompts == 4 && defaults.string(forKey: UpdateCheck.key) == skipped)
    let later = candidate("v7.0.11")
    await run([later, later])
    precondition(opened.map(\.absoluteString) == ["https://github.com/BradGroux/veritas-kanban/releases/tag/v7.0.11"])
    precondition(defaults.object(forKey: "automation") as? Bool == false)
    precondition(defaults.string(forKey: "interruption") == "draft")
    print("Channel, offline, withdrawal, changed target, failed refresh, skip and later review passed.")
  }
}
