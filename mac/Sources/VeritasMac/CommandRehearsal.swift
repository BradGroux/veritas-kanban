import WebKit

extension Rehearsal {
  // Exercise the actual menu items, including SwiftUI's focused scene routing.
  static func commands(_ workspace: Workspace, window: NSWindow, dark: Bool) async throws {
    let web = workspace.web
    guard active, workspace.address == Address.personal,
          web.configuration.websiteDataStore.identifier == store else { exit(70) }
    func check(_ label: String, _ condition: () async throws -> Bool) async throws {
      for _ in 0..<80 {
        if try await condition() {
          try emit(["command": label, "dark": dark, "passed": true])
          return
        }
        try await Task.sleep(for: .milliseconds(75))
      }
      try emit(["failed": label])
      exit(71)
    }
    func script(_ code: String) async throws -> Bool {
      try await web.evaluateJavaScript(code) as? Bool == true
    }
    func menu(_ label: String) -> NSMenu? {
      NSApp.mainMenu?.items.compactMap(\.submenu).first { $0.item(withTitle: label) != nil }
    }
    func perform(_ label: String) async throws {
      for _ in 0..<80 {
        if window.isKeyWindow, let m = menu(label) {
          m.delegate?.menuNeedsUpdate?(m)
          m.update()
          let index = m.indexOfItem(withTitle: label)
          if index >= 0, m.item(at: index)?.isEnabled == true {
            m.performActionForItem(at: index)
            return
          }
        }
        try await Task.sleep(for: .milliseconds(75))
      }
      try emit(["unavailable": label])
      exit(72)
    }
    window.makeKeyAndOrderFront(nil)
    window.makeFirstResponder(web)
    NSApp.activate(ignoringOtherApps: true)
    guard try await script("if (isDark(db) !== \(dark)) action('theme'); true") else { exit(73) }
    try await check("Appearance") {
      try await script("!saving && !queued && document.body.classList.contains('dark') === \(dark)")
    }
    for (label, destination) in [("My Work","mine"), ("Inbox","inbox"), ("Library","library"),
                                 ("Reports","reports"), ("Settings","settings")] {
      try await perform(label)
      try await check(label) { try await script("page === '\(destination)' && !screens.length") }
    }
    try await perform("New Task")
    try await check("New Task") { try await script("!!document.querySelector('.screen [name=title]')") }
    guard try await script("""
      { const field = document.querySelector('.screen [name=title]');
      field.value='Review pricing';
      field.dispatchEvent(new Event('input', {bubbles:true}));
      field.form.requestSubmit(); } true
      """) else { exit(73) }
    try await check("Saved task") { try await script("!saving && !queued && db.tasks.length===1") }
    _ = try await script("openTask(db.tasks[0].id);true")
    try await perform("New Task")
    try await check("New Task from task detail") { try await script("!!document.querySelector('.screen [name=title]')") }
    _ = try await script("document.querySelector('.screen [name=title]').value='Draft';true")
    try await perform("New Task")
    try await check("Preserve open draft") { try await script("document.querySelector('.screen [name=title]')?.value==='Draft' && screens.length===1") }
    _ = try await script("action('close');db.boardOnly=true;go('project');true")
    for (label, destination) in [("Library","library"), ("Reports","reports")] {
      try await perform(label)
      try await check(label + " from Board only") { try await script("page === '\(destination)'") }
    }
    try await perform("Ask AI…")
    try await check("Ask AI") { try await script("!!document.querySelector('.chat-panel textarea')") }
    _ = try await script("closeChat();true")
    for (label, section) in [("Open Task Link…", WorkspaceReview.Section.link),
                              ("Connect to Local Server…", .local), ("Connect to Team…", .team),
                              ("Erase Personal Board…", .backup)] {
      try await perform(label)
      try await check(label) { workspace.review.section == section && window.attachedSheet == nil }
      workspace.review.finish()
      try await check(label + " cancel") { workspace.review.section == nil && !workspace.erasing }
    }
    guard CloudAccount.store("fictional-" + UUID().uuidString), CloudAccount.load() != nil else { exit(75) }
    try await perform("Disconnect OpenAI")
    try await check("Disconnect OpenAI") { CloudAccount.load() == nil }
    for label in ["VERITAS Support", "Privacy Policy"] {
      try await perform(label)
      try await check(label) { NSApp.windows.contains { $0.title == label && $0.isVisible } }
      NSApp.windows.first { $0.title == label }?.close()
      window.makeKeyAndOrderFront(nil)
    }
    try await perform("Personal Board")
    try await check("Personal Board") { window.isKeyWindow && web.window === window }
    let direct = menu("Check GitHub for Updates…") != nil
    let storeMenu = menu("Open App Store for Updates") != nil
    try await check("Update command availability") {
      direct == (UpdateCheck.channel == "direct") && storeMenu == (UpdateCheck.channel == "store")
    }
    try await check("Board retained") { try await script("db.tasks.length===1 && db.tasks[0].title==='Review pricing'") }
  }
}
