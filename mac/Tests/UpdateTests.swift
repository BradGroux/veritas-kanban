@main
struct UpdateTests {
  static func main() {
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
  }
}
