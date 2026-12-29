// From mac, run cat Sources/VeritasMac/HelpPage.swift Tests/HelpPageTests.swift | swift -swift-version 6 -
@MainActor
func verifyHelp() async throws {
  let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
    .deletingLastPathComponent().appendingPathComponent("docs/mac", isDirectory: true)
  let config = WKWebViewConfiguration()
  config.websiteDataStore = .nonPersistent()
  config.defaultWebpagePreferences.allowsContentJavaScript = false
  let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 360, height: 320), configuration: config)
  let delegate = HelpPage.Coordinator()
  view.navigationDelegate = delegate
  var opened: [URL] = []
  delegate.openExternal = { opened.append($0) }
  func waitForPage(_ name: String) async throws {
    for _ in 0..<150 {
      if !view.isLoading, view.url?.lastPathComponent == name,
        try await view.evaluateJavaScript("!!document.querySelector('main h1')") as? Bool == true {
        return
      }
      try await Task.sleep(for: .milliseconds(20))
    }
    fatalError("Expected bundled page " + name)
  }
  for theme in [NSAppearance.Name.aqua, .darkAqua] {
    view.appearance = NSAppearance(named: theme)
    for name in ["index.html", "privacy.html"] {
      view.loadFileURL(root.appendingPathComponent(name), allowingReadAccessTo: root)
      try await waitForPage(name)
      let links = try await view.evaluateJavaScript("Array.from(document.links,a=>a.href)") as! [String]
      precondition(!links.isEmpty)
      for (index, href) in links.enumerated() {
        let target = URL(string: href)!
        opened.removeAll()
        _ = try await view.evaluateJavaScript("document.links[\(index)].click()")
        if target.isFileURL {
          try await waitForPage(target.lastPathComponent)
          precondition(opened.isEmpty)
          view.loadFileURL(root.appendingPathComponent(name), allowingReadAccessTo: root)
          try await waitForPage(name)
        } else {
          for _ in 0..<100 where opened.isEmpty { try await Task.sleep(for: .milliseconds(20)) }
          precondition(opened == [target] && view.url?.lastPathComponent == name, href)
        }
      }
      print(theme.rawValue, name, links.count, "links passed")
    }
  }
}
try await verifyHelp()
