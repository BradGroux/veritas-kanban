import SwiftUI
import WebKit

enum Address {
  static let personal = URL(string: "https://personal.veritas.invalid/?personal")!
  // Legacy task links have no workspace. They must never select a server.
  static func taskFragment(_ url: URL) -> String? {
    guard url.absoluteString.utf8.count <= 4096,
      let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
      parts.scheme?.lowercased() == "veritas", parts.host?.lowercased() == "task",
      parts.user == nil, parts.password == nil, parts.port == nil, parts.fragment == nil,
      parts.path.wholeMatch(of: /\/(?:(?:VK-)?[0-9]+|task_[A-Za-z0-9_-]+)/) != nil
    else { return nil }
    let keys = ["tab", "mode", "event", "attempt", "check", "decision", "proof"]
    let items = parts.queryItems ?? []
    guard Set(items.map(\.name)).count == items.count,
      items.allSatisfy({ keys.contains($0.name) && $0.value?.isEmpty == false })
    else { return nil }
    return "#task" + parts.path + (parts.percentEncodedQuery.map { "?" + $0 } ?? "")
  }

  static func local(_ input: String) -> URL? {
    guard input.wholeMatch(of: /[1-9][0-9]{0,4}/) != nil,
      let port = UInt16(input)
    else { return nil }
    return URL(string: "http://127.0.0.1:\(port)/")
  }

  static func team(_ input: String) -> URL? {
    var host = input.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if host.hasPrefix("https://") { host.removeFirst(8) }
    if host.hasSuffix("/") { host.removeLast() }
    let parts = host.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 4, parts.suffix(2) == ["ts", "net"],
      parts.prefix(2).allSatisfy({
        $0.count <= 63 && !$0.hasPrefix("-") && !$0.hasSuffix("-")
          && $0.wholeMatch(of: /[a-z0-9-]+/) != nil
      })
    else { return nil }
    return URL(string: "https://" + host + "/")
  }
}

@MainActor
final class Workspace: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate {
  private lazy var files = WorkspaceFiles { [weak self] in
    self?.review.fileSaveFailed()
  }
  let codingTask = CodingTask()
  let personalAgent = PersonalAgent()
  #if VERITAS_RUST_CORE
    private let rustCore = RustPersonalCore()
  #endif
  let review = WorkspaceReview()
  let web: WKWebView
  let address: URL
  // Use the same click path as the sidebar so draft and permission checks still run.
  // Compact boards omit Library and Reports. Task detail omits the New task button.
  func boardCommand(_ action: String) {
    guard review.section == nil, !erasing else { return }
    web.callAsyncJavaScript("""
      const root = document.getElementById('app');
      if (!root?.querySelector('main header') || document.querySelector('dialog[open]')) return;
      if (document.querySelector('.screen [data-form^="create:"]') && key === 'new') {
        document.querySelector('.screen [name=title]')?.focus();
        return;
      }
      const scope = key === 'new' ? 'main header' : 'aside';
      const target = root.querySelector(scope + ' [data-a="' + key + '"]');
      if (target) { target.click(); return; }
      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.hidden = true;
      trigger.dataset.a = key;
      root.append(trigger);
      try { trigger.click(); } finally { trigger.remove(); }
      """, arguments: ["key": action], in: nil, in: .page, completionHandler: nil)
  }

  var localPort: Int? {
    address.host == "127.0.0.1" ? address.port : nil
  }
  @Published var enteredPort = "7030"
  var connectingLocal: Bool {
    get { review.section == .local }
    set { review.toggle(.local, newValue) }
  }
  var connecting: Bool {
    get { review.section == .team }
    set { review.toggle(.team, newValue) }
  }
  @Published var enteredHost = ""
  private var signOutRetry: Task<Void, Never>?
  @Published var failure: String? {
    didSet {
      if failure != nil { endPage(clearSessionKey: false) }
    }
  }
  var confirmingErase: Bool {
    get { review.section == .backup }
    set { review.toggle(.backup, newValue) }
  }
  @Published var offerMigration = false
  @Published private(set) var erasing = false

  func erasePersonalBoard() async {
    guard address == Address.personal, !erasing else { return }
    endPage(clearSessionKey: true)
    erasing = true
    defer { erasing = false }
    // Close the old page and its IndexedDB connection before clearing storage.
    web.loadSimulatedRequest(URLRequest(url: address), responseHTML: "<body id='resetting'></body>")
    for _ in 0..<80 {
      try? await Task.sleep(for: .milliseconds(100))
      if (try? await web.evaluateJavaScript("document.body?.id === 'resetting'")) as? Bool == true {
        let store = web.configuration.websiteDataStore
        let types = WKWebsiteDataStore.allWebsiteDataTypes()
        let domains = ["veritas.invalid", Address.personal.host!]
        let records = await store.dataRecords(ofTypes: types).filter {
          domains.contains($0.displayName)
        }
        guard !records.isEmpty else { break }
        await store.removeData(ofTypes: types, for: records)
        let remaining = await store.dataRecords(ofTypes: types)
        guard !remaining.contains(where: { domains.contains($0.displayName) }) else { break }
        load()
        return
      }
    }
    failure =
      "Could not confirm removal of the personal board. Reopen the board to check its contents."
  }
  init(address: URL) {
    self.address = Rehearsal.active ? Rehearsal.address : address
    // Check once per workspace. A view reappearing must not undo Later.
    offerMigration = !Rehearsal.active && address == Address.personal
      && !ProcessInfo.processInfo.arguments.contains("--verify")
      && NSWorkspace.shared.urlForApplication(withBundleIdentifier: "io.digitalmeld.veritas-kanban") != nil
    if address.host == "127.0.0.1", let port = address.port { enteredPort = String(port) }
    let configuration = WKWebViewConfiguration()
    // HTTP cookies are host-scoped. Keep separate local servers in separate stores.
    if self.address.host == "127.0.0.1", let port = self.address.port {
      let identifier = UUID(uuidString: String(format: "3B33628A-A7EC-4C68-97E7-5B880000%04X", port))!
      configuration.websiteDataStore = WKWebsiteDataStore(forIdentifier: identifier)
    }
    #if DEBUG
      if ProcessInfo.processInfo.arguments.contains("--verify") {
        configuration.websiteDataStore = .nonPersistent()
      }
    #endif
    if Rehearsal.active {
      configuration.websiteDataStore = Rehearsal.address == Address.personal ? WKWebsiteDataStore(forIdentifier: Rehearsal.store) : .nonPersistent()
    }
    let bundle = Bundle.main
    let build = Int(bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "") ?? 0
    let channel = bundle.object(forInfoDictionaryKey: "VeritasChannel") as? String ?? "development"
    let distribution = ["store", "direct"].contains(channel) ? channel : "development"
    configuration.userContentController.addUserScript(WKUserScript(
      source: "window.veritasBuild = {number: \(build), channel: '\(distribution)'}",
      injectionTime: .atDocumentStart, forMainFrameOnly: true))
    if self.address == Address.personal {
      configuration.userContentController.addScriptMessageHandler(codingTask, contentWorld: .page, name: "codingTask")
      personalAgent.install(configuration.userContentController)
      #if VERITAS_RUST_CORE
        rustCore.install(configuration.userContentController)
      #endif
    } else {
      configuration.userContentController.addUserScript(WKUserScript(
        source: "window.veritasServerWindow = true",
        injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }
    web = WKWebView(frame: .zero, configuration: configuration)
    super.init()
    personalAgent.review = review
    web.uiDelegate = self
    web.navigationDelegate = self
    if Rehearsal.active {
      Task { await Rehearsal.run(self) }
      return
    }
    #if DEBUG
      if address == Address.personal,
        ProcessInfo.processInfo.arguments.contains("--verify"),
        ProcessInfo.processInfo.arguments.contains("--previous-client")
      {
        guard !configuration.websiteDataStore.isPersistent,
          let previous = Bundle.main.url(forResource: "Previous", withExtension: "html"),
          let html = try? String(contentsOf: previous, encoding: .utf8)
        else { exit(9) }
        web.loadSimulatedRequest(URLRequest(url: address), responseHTML:
          html.replacingOccurrences(of: "vk-build", with: UUID().uuidString))
      } else {
        load()
      }
    #else
      load()
    #endif
    #if DEBUG
      if ProcessInfo.processInfo.arguments.contains("--verify") {
        if address != Address.personal || ProcessInfo.processInfo.environment["VK_VERIFY_PORT"] == nil {
          Task { await verify() }
        } else {
          Self.personalTestWindow = self
        }
      }
    #endif
  }
  #if DEBUG
    #if VERITAS_RUST_CORE
      private func verifyRustRules() async -> Bool {
        let result = try? await web.callAsyncJavaScript(
          """
          const handler = webkit.messageHandlers.veritasCore;
          const call = async (request) => JSON.parse(await handler.postMessage(JSON.stringify(request)));
          const supported = await call({version:1, action:'ping'});
          const unsupported = await call({version:2, action:'ping'});
          const invalid = await call({
            version:1, action:'board.links', board:{tasks:[{id:1, parent:2}]}
          });
          const malformed = JSON.parse(await handler.postMessage('malformed'));
          return supported.version === 1 && supported.ok && supported.result === null &&
            !unsupported.ok && unsupported.error.status === 409 &&
            !invalid.ok && invalid.error.status === 400 &&
            !malformed.ok && malformed.error.status === 400;
          """, arguments: [:], in: nil, contentWorld: .page
        )
        return result as? Bool == true
      }
    #endif

    private static weak var personalTestWindow: Workspace?

    private func verifyWindowSwitch() async throws {
      guard let board = Self.personalTestWindow, let window = board.web.window,
        !board.web.configuration.websiteDataStore.isPersistent else { exit(41) }
      let personal = board.web
      _ = try await personal.evaluateJavaScript("""
        document.querySelector('.switch-workspace').click();
        document.querySelector('dialog a[href="/"]').click();
        """)
      for _ in 0..<80 where !board.connectingLocal { try await Task.sleep(for: .milliseconds(50)) }
      guard board.connectingLocal, !board.connecting else { exit(48) }
      board.connectingLocal = false
      print("Personal workspace link opened the local server inspector.")
      let prepare = try await personal.callAsyncJavaScript("""
        const pause = () => new Promise(resolve => setTimeout(resolve, 80));
        document.querySelector('header [data-a=new]').click();
        await pause();
        const title = document.querySelector('.screen [name=title]');
        title.value = "Unsent Mac draft";
        title.dispatchEvent(new Event('input', {bubbles:true}));
        return !JSON.stringify(db).includes("Mac recovery check");
        """, arguments: [:], in: nil, contentWorld: .page)
      guard prepare as? Bool == true else { exit(42) }
      guard let serverWindow = web.window, serverWindow !== window else { exit(46) }
      serverWindow.makeKeyAndOrderFront(nil)
      guard NSApp.orderedWindows.first === serverWindow else { exit(47) }
      _ = try await web.evaluateJavaScript("""
        go("mine");
        document.querySelector('.switch-workspace').click();
        document.querySelector('dialog [name=host]').value = "board.example.ts.net";
        document.querySelector('dialog form').requestSubmit();
        """)
      for _ in 0..<80 where !connecting { try await Task.sleep(for: .milliseconds(50)) }
      guard connecting, enteredHost == "board.example.ts.net", !board.connecting else { exit(49) }
      connecting = false
      print("Team hostname reached the originating window only.")
      let opened = try await web.callAsyncJavaScript("""
        document.querySelector('.switch-workspace').click();
        const route = document.querySelector('dialog a.mac-personal');
        if (!route || !document.querySelector('dialog a[href="/?personal"]')) return false;
        route.click();
        return true;
        """, arguments: [:], in: nil, contentWorld: .page)
      guard opened as? Bool == true else { print("Mac Personal Board route missing"); exit(43) }
      // A background app can reorder its own windows without taking keyboard focus.
      for _ in 0..<80 where NSApp.orderedWindows.first !== window {
        try await Task.sleep(for: .milliseconds(50))
      }
      guard NSApp.orderedWindows.first === window,
        try await personal.evaluateJavaScript("document.querySelector('.screen [name=title]')?.value") as? String == "Unsent Mac draft",
        try await web.evaluateJavaScript("!session.personal && live.readyState === 1 && db.tasks.some(t => t.title === 'Mac recovery check') && !JSON.stringify(db).includes('Unsent Mac draft')") as? Bool == true
      else { print("Window switch lost a draft or server state"); exit(44) }
      print("Returned to the existing Mac personal draft with the server task and connection intact.")
    }

    private func verifyErase() async {
      guard !web.configuration.websiteDataStore.isPersistent else { exit(5) }
      let other = WKWebView(frame: .zero, configuration: web.configuration)
      let request = URLRequest(url: URL(string: "https://workspace.example.org/")!)
      other.loadSimulatedRequest(
        request,
        responseHTML:
          "<script>localStorage.keep = 'yes';document.cookie='session=keep; Secure; SameSite=Strict'</script>"
      )
      for _ in 0..<50 {
        try? await Task.sleep(for: .milliseconds(100))
        if (try? await other.evaluateJavaScript("localStorage.keep")) as? String == "yes" { break }
      }
      guard (try? await other.evaluateJavaScript("localStorage.keep")) as? String == "yes" else {
        exit(6)
      }
      guard
        (try? await web.evaluateJavaScript(
          "localStorage.eraseTest = sessionStorage.eraseTest = 'draft'; true")) as? Bool == true
      else { exit(8) }
      await erasePersonalBoard()
      other.loadSimulatedRequest(request, responseHTML: "<body id='check'></body>")
      for _ in 0..<80 {
        try? await Task.sleep(for: .milliseconds(100))
        if (try? await other.evaluateJavaScript(
          "document.body.id==='check' && localStorage.keep==='yes' && document.cookie.includes('session=keep')"
        )) as? Bool == true,
          (try? await web.evaluateJavaScript(
            "document.querySelector('[data-a=new]')!==null && !localStorage.eraseTest && !sessionStorage.eraseTest && !db.tasks.some(t=>t.title==='Mac recovery check')"
          )) as? Bool == true
        {
          print("Personal erase and isolation of other website data passed.")
          return
        }
      }
      print(failure ?? "Failed to verify personal erase and origin isolation")
      exit(7)
    }
    private func verify() async {
      guard Address.local("7030")?.absoluteString == "http://127.0.0.1:7030/",
        ["0", "65536", "-1", "7030/path", "7030@host", " 7030", "07030"].allSatisfy({ Address.local($0) == nil }),
        Address.team("board.example.ts.net")?.absoluteString == "https://board.example.ts.net/",
        Address.team("http://a.b.ts.net") == nil,
        Address.team("https://a.b.ts.net@bad.example") == nil,
        Address.team("a.b.ts.net/path") == nil
      else { exit(2) }
      if ProcessInfo.processInfo.arguments.contains("--verify-task-delivery") {
        for _ in 0..<100 {
          if showingTaskLink { break }
          try? await Task.sleep(for: .milliseconds(100))
        }
        guard showingTaskLink, taskLink == "veritas://task/task_fixture?tab=work-products" else {
          print("No task URL delivery")
          exit(4)
        }
        showingTaskLink = false
        print("macOS delivered the task URL to the isolated board.")
      }
      var submitted = false
      for _ in 0..<100 {
        try? await Task.sleep(for: .milliseconds(150))
        if address != Address.personal && !submitted {
          let env = ProcessInfo.processInfo.environment
          submitted =
            (try? await web.callAsyncJavaScript(
              """
                const form = document.querySelector('.gate form');
                if (!form || !form.elements.password) return false;
                form.elements.username.value = user;
                form.elements.password.value = password;
                form.requestSubmit();
                return true;
              """,
              arguments: [
                "user": env["VK_FIXTURE_USER"] ?? "", "password": env["VK_FIXTURE_PASSWORD"] ?? "",
              ], in: nil, contentWorld: .page)) as? Bool ?? false
        }
        if let ready = try? await web.evaluateJavaScript(
          "document.querySelector('[data-a=new]') !== null") as? Bool, ready
        {
          if address != Address.personal {
            guard (try? await web.evaluateJavaScript("!window.webkit?.messageHandlers?.personalAgent && !window.webkit?.messageHandlers?.codingTask && !window.webkit?.messageHandlers?.veritasCore")) as? Bool == true
            else { exit(14) }
            guard submitted,
              (try? await web.evaluateJavaScript("live?.readyState === 1")) as? Bool == true
            else { continue }
          }
          _ = try? await web.evaluateJavaScript("document.querySelector('[data-a=new]').click()")
          try? await Task.sleep(for: .milliseconds(400))
          if let visible = try? await web.evaluateJavaScript(
            "document.body.innerText.includes('Create task')") as? Bool, visible
          {
            #if VERITAS_RUST_CORE
              let priorGraphChecks = rustCore.graphChecks
            #endif
            let saved = try? await web.callAsyncJavaScript(
              """
              const title = document.querySelector('.screen [name=title]');
              title.value = 'Mac recovery check';
              title.dispatchEvent(new Event('input', {bubbles:true}));
              document.querySelector('.screen .primary').click();
              for (let n=0; n<100; n++) {
                await new Promise(r=>setTimeout(r,50));
                if (!saving && !queued && !failed && db.tasks.some(t=>t.title==='Mac recovery check')) return true;
              }
              return false;
              """, arguments: [:], in: nil, contentWorld: .page)
            guard saved as? Bool == true else {
              print("Task save failed")
              exit(3)
            }
            let upgrading = address == Address.personal &&
              ProcessInfo.processInfo.arguments.contains("--previous-client")
            #if VERITAS_RUST_CORE
              if address == Address.personal, !upgrading {
                guard rustCore.graphChecks > priorGraphChecks, await verifyRustRules() else {
                  print("Personal task did not reach the embedded Rust rule engine.")
                  exit(15)
                }
                print("Embedded Rust checked the Personal Board task save.")
              }
            #endif
            // Inspect local choices without opening a repository or contacting a provider.
            let routing = """
              const panel = document.createElement("div");
              panel.innerHTML = codingControls(db.tasks[0], false);
              const menu = panel.querySelector("#coding-provider");
              const options = Array.from(menu.options, option => option.value);
              // Compare only providers available to the previous build.
              const shared = id => !["claude-code", "pi-cli", "antigravity"].includes(id);
              const profiles = options.filter(shared);
              const expected = previous ? supported.filter(shared) : supported;
              const actual = previous ? profiles : options;
              if (!session.personal || actual.length !== expected.length ||
                  new Set(options).size !== options.length || !expected.every(id => actual.includes(id)) ||
                  !chatProviders().includes("OpenAI") || codingJob)
                return null;
              const chats = chatProviders();
              if (!previous && !chats.includes("ChatGPT via Codex")) return null;
              return JSON.stringify([profiles, menu.value, chats.filter(name => !["ChatGPT via Codex", "Google Antigravity"].includes(name)), preferredAgent(),
                db.defaultAgent, db.tasks[0].executor]);
              """
            var oldRouting: String?
            if upgrading {
              oldRouting = try? await web.callAsyncJavaScript(
                routing, arguments: ["previous": true, "supported": codingTask.providers], in: nil, contentWorld: .page) as? String
              guard oldRouting != nil else { print("Previous routing unavailable"); exit(10) }
              let prepared = try? await web.callAsyncJavaScript(
                """
                const settled = async () => {
                  for (let i = 0; i < 100; i++) {
                    await new Promise(r => setTimeout(r, 50));
                    if (!saving && !queued && !failed) return true;
                  }
                  return false;
                };
                chooseProductMode("operations");
                if (!await settled() || matchingSettings().length !== 20) return false;
                chooseProductMode("board-only");
                return await settled() && db.boardOnly && db.previousMode === "operations";
                """, arguments: [:], in: nil, contentWorld: .page)
              guard prepared as? Bool == true else { print("Previous settings setup failed"); exit(10) }
            }
            let old = try? await web.evaluateJavaScript("performance.timeOrigin")
            load()
            for _ in 0..<80 {
              try? await Task.sleep(for: .milliseconds(125))
              if let current = try? await web.evaluateJavaScript("performance.timeOrigin")
                as? Double,
                current != old as? Double,
                (try? await web.evaluateJavaScript(
                  "db.tasks.some(t=>t.title==='Mac recovery check')")) as? Bool == true
              {
                print(
                  address == Address.personal
                    ? "Offline personal board, save and reload passed."
                    : "Server sign-in, live socket, save and reload passed.")
                guard let taskID = try? await web.evaluateJavaScript(
                  "db.tasks.find(t=>t.title==='Mac recovery check').id") as? Int,
                  let link = URL(string: "veritas://task/VK-\(taskID)?tab=work-products"),
                  Address.taskFragment(link) == "#task/VK-\(taskID)?tab=work-products",
                  Address.taskFragment(URL(string: "veritas://task/task_old?mode=plan")!) != nil,
                  Address.taskFragment(URL(string: "veritas://task/1?server=other")!) == nil,
                  Address.taskFragment(URL(string: "veritas://task/1/2")!) == nil,
                  Address.taskFragment(URL(string: "veritas://task/1?tab=plan&tab=agent")!) == nil,
                  await openTaskURL(link)
                else { print("Task URL dispatch failed"); exit(4) }
                let linked = try? await web.callAsyncJavaScript(
                  """
                  for (let i=0; i<100; i++) {
                    if (task()?.id === expected && taskSection === 'Results') return true;
                    await new Promise(r=>setTimeout(r,50));
                  }
                  return false;
                  """, arguments: ["expected": taskID], in: nil, contentWorld: .page)
                guard linked as? Bool == true else { print("Task URL navigation failed"); exit(4) }
                print("Legacy task link opened Results in the selected workspace.")
                if address == Address.personal {
                  if ProcessInfo.processInfo.arguments.contains("--verify-navigation") {
                    do {
                      let checked = try await verifyNavigation(taskID, dispatch: openTaskURL)
                      print("Verified", checked, "native task links across all nine presets.")
                    }
                    catch { print(error); exit(11) }
                    exit(0)
                  }
                  let checked = try? await web.callAsyncJavaScript(
                    """
                    const file = await browserBoard.backup(session);
                    const plan = await browserBoard.preview(file.blob ?? new Blob([JSON.stringify(file)]),session);
                    return plan.tasks === 1 && plan.changes > 0;
                    """, arguments: [:], in: nil, contentWorld: .page)
                  guard checked as? Bool == true else {
                    print("Personal backup check failed")
                    exit(8)
                  }
                  if upgrading {
                    guard let current = try? await web.callAsyncJavaScript(
                      routing, arguments: ["previous": false, "supported": codingTask.providers], in: nil, contentWorld: .page) as? String,
                      current == oldRouting
                    else { print("Personal provider routing changed"); exit(10) }
                    print("Personal chat and coding provider choices survived upgrade.")
                    let restored = try? await web.callAsyncJavaScript(
                      """
                      const core = ["general","board","tasks","notifications","multi-user","security",
                        "workspace-capabilities","shared-resources","trackers","doc-freshness",
                        "data","maintenance","manage"];
                      const optional = ["agents","delegation","scheduler","queue-monitors",
                        "reflections","tool-policies","enforcement"];
                      const exact = ids => {
                        const actual = matchingSettings().map(item => item.id);
                        return actual.length === ids.length && ids.every(id => actual.includes(id));
                      };
                      if (typeof browserBoard.estimatedBackupBytes !== "function" ||
                          !db.boardOnly || db.productMode?.selectedMode !== "board-only" ||
                          db.previousMode !== "operations" || !exact(core)) return false;
                      chooseProductMode(db.previousMode);
                      for (let i = 0; i < 100; i++) {
                        await new Promise(r => setTimeout(r, 50));
                        if (!saving && !queued && !failed)
                          return !db.boardOnly && db.productMode?.selectedMode === "operations" &&
                            exact([...core, ...optional]);
                      }
                      return false;
                      """, arguments: [:], in: nil, contentWorld: .page)
                    guard restored as? Bool == true else { print("Upgraded settings verification failed"); exit(10) }
                    print("Verified 13 Board only sections, 7 hidden sections and restored Operations mode.")
                    print("Previous client task and history survived the client upgrade.")
                  }
                  print("Checked the offline personal backup and task history.")
                  if ProcessInfo.processInfo.arguments.contains("--verify-ai") {
                    guard CloudAccount.verifyStorage() else {
                      print("Temporary Keychain round trip failed.")
                      exit(15)
                    }
                    print("Temporary Keychain storage, replacement and removal passed.")
                    var consent = ChatApproval()
                    let thread = UUID()
                    guard !consent.covers(thread, context: "task") else { exit(15) }
                    consent.allow(thread, context: "task")
                    guard consent.covers(thread, context: "task"),
                      !consent.covers(UUID(), context: "task"),
                      !consent.covers(thread, context: "updated task"),
                      !consent.covers(thread, context: "skill + task")
                    else { exit(15) }
                    consent.allow(thread, context: "")
                    guard !consent.covers(thread, context: "") else { exit(15) }
                    print("Checked follow-up approval boundaries.")
                    let response = try? await web.callAsyncJavaScript(
                      """
                      openTask(db.tasks.find(t=>t.title==='Mac recovery check').id);
                      switchSection('Run');
                      document.querySelector('[data-a=askTask]').click();
                      const picker = document.querySelector('.agent-choice');
                      if (!picker) return "Missing picker";
                      picker.value = "On this Mac";
                      if (!picker.value) return "On-device model unavailable";
                      picker.dispatchEvent(new Event('change', {bubbles:true}));
                      const form = picker.form;
                      form.elements.text.value = "What is the title of the linked task? Answer with its title.";
                      form.elements.text.dispatchEvent(new Event('input', {bubbles:true}));
                      form.requestSubmit();
                      for(let i=0; i<900; i++){
                        await new Promise(resolve=>setTimeout(resolve,100));
                        const c = selectedChat();
                        if(c?.notice) return c.notice;
                        if(c?.messages.at(-1)?.role === 'assistant') return c.messages.at(-1).body;
                      }
                      return "timeout";
                      """, arguments: [:], in: nil, contentWorld: .page)
                    guard let text = response as? String, text.localizedCaseInsensitiveContains("Mac recovery check")
                    else { print("On-device task check failed", response ?? "script error"); exit(13) }
                    print("On-device task context and response passed.")
                    let checks = try? await web.callAsyncJavaScript(
                      """
                      await savingDone;
                      const stored = await api("state");
                      const chat = stored.shared.chats.find(c=>c.id===selectedChat().id);
                      if(chat.pending || chat.messages.at(-1)?.role !== "assistant") return false;
                      const bridge = window.webkit.messageHandlers.personalAgent;
                      const id = crypto.randomUUID();
                      const job = bridge.postMessage({id,action:"send",provider:"On this Mac",prompt:"Explain how to plan a project."});
                      await bridge.postMessage({id,action:"cancel"});
                      if ((await job).status !== "cancelled") return false;
                      const approval = await bridge.postMessage({id:crypto.randomUUID(),action:"send",provider:"OpenAI",prompt:"Cancel this test request."});
                      return approval.status === "cancelled";
                      """, arguments: [:], in: nil, contentWorld: .page)
                    guard checks as? Bool == true else { print("Agent checks failed"); exit(15) }
                    print("Stored reply, cancellation and OpenAI consent cancellation passed.")
                  }
                  await verifyErase()
                } else {
                  let replied = try? await web.callAsyncJavaScript(
                    """
                    const task = db.tasks.find(t => t.title === 'Mac recovery check');
                    openTask(task.id);
                    document.querySelector('header .chat-launch').click();
                    const wait = () => new Promise(resolve => setTimeout(resolve, 50));
                    for (let i=0; i<80 && !document.querySelector('.agent-choice'); i++) await wait();
                    const picker = document.querySelector('.agent-choice');
                    if (!picker || chatTask !== task.id) return 'Missing task provider';
                    picker.value = 'My harness';
                    picker.dispatchEvent(new Event('change', {bubbles:true}));
                    const form = picker.form;
                    form.elements.text.value = 'Mac agent check';
                    form.elements.text.dispatchEvent(new Event('input', {bubbles:true}));
                    const review = form.querySelector('.cloud-preview');
                    if (!review) return 'Missing provider preview';
                    review.open = true;
                    for (let i=0; i<80 && !review.querySelector('pre')?.textContent.includes('Mac agent check'); i++) await wait();
                    if (!review.querySelector('pre')?.textContent.includes('Mac agent check')) return 'Preview unavailable';
                    form.requestSubmit();
                    for (let i=0; i<120; i++) {
                      if (document.querySelector('.chat-log')?.innerText.includes('Mac provider reply')) return true;
                      await wait();
                    }
                    return false;
                    """, arguments: [:], in: nil, contentWorld: .page)
                  guard replied as? Bool == true else { print("Task agent chat failed", replied ?? "script error"); exit(12) }
                  print("Task-linked agent request and reply passed.")
                  do { try await verifyWindowSwitch() }
                  catch { print(error); exit(45) }
                }
                exit(0)
              }
            }
            print("Saved task missing after reload")
            exit(4)
          }
        }
      }
      print(
        "Verification failed", failure ?? "",
        (try? await web.evaluateJavaScript("document.body.innerText.slice(0,150)")) ?? "")
      exit(1)
    }
  #endif
  var showingTaskLink: Bool {
    get { review.section == .link }
    set { review.toggle(.link, newValue) }
  }
  @Published var taskLink = ""
  @Published var linkError: String?

  func openTaskURL(_ url: URL) async -> Bool {
    guard !Rehearsal.active else { return false }
    return await deliverTaskURL(url)
  }

  // Run only the fixed personal-board link in the isolated rehearsal profile.
  func verifyProjectLink() async throws -> Bool {
    guard Rehearsal.active, address == Address.personal,
      web.configuration.websiteDataStore.identifier == Rehearsal.store,
      let id = try await web.evaluateJavaScript(
        "page === 'mine' && homePreference('start') === 'home' ? db.tasks.find(t=>t.title==='Launch notes' && t.p===1)?.id : null"
      ) as? Int,
      let url = URL(string: "veritas://task/VK-\(id)?tab=work-products"),
      await deliverTaskURL(url)
    else { return false }
    let opened = try await web.callAsyncJavaScript(
      """
      for (let i = 0; i < 100; i++) {
        if (page === 'task' && task()?.id === id && document.querySelector('.detail h1'))
          return taskSection === 'Results' && task().p === 1 && homePreference('start') === 'home';
        await new Promise(r => setTimeout(r, 30));
      }
      return false;
      """, arguments: ["id": id], in: nil, contentWorld: .page)
    guard opened as? Bool == true else { return false }
    if CommandLine.arguments.contains("--all-project-links") {
      let checked = try await verifyNavigation(id, dispatch: deliverTaskURL)
      try Rehearsal.emit(["links": checked])
    }
    return true
  }

  private func deliverTaskURL(_ url: URL) async -> Bool {
    guard let fragment = Address.taskFragment(url) else { return false }
    do {
      let result = try await web.callAsyncJavaScript(
        """
        if (typeof openTaskLink !== "function") return "link handler missing";
        if (!document.querySelector("header")) return "board header missing";
        if (document.querySelector(".screen, dialog[open]")) return "editor open";
        if (failed) return "save failed";
        if (saving || queued) return "save pending";
        if (location.hash === fragment) openTaskLink();
        else location.hash = fragment;
        return true;
        """, arguments: ["fragment": fragment], in: nil, contentWorld: .page)
      if Rehearsal.active, let reason = result as? String {
        print("Task link blocked:", reason)
      }
      return result as? Bool == true
    } catch {
      if Rehearsal.active { print("Task link dispatch error", (error as NSError).code) }
      return false
    }
  }

  // A send decision belongs to the page that requested it. Only a reload
  // or recovery in the same window may keep an unsaved key.
  func endPage(clearSessionKey: Bool) {
    signOutRetry?.cancel()
    signOutRetry = nil
    codingTask.cancel()
    personalAgent.reset(clearSessionKey: clearSessionKey)
    #if VERITAS_RUST_CORE
      rustCore.reset()
    #endif
  }

  func load() {
    endPage(clearSessionKey: false)
    failure = nil
    let request = URLRequest(url: address)
    if address == Address.personal {
      guard let path = Bundle.main.url(forResource: "Personal", withExtension: "html"),
        let page = try? String(contentsOf: path, encoding: .utf8)
      else {
        failure = "Reinstall VERITAS to restore the offline workspace."
        return
      }
      web.loadSimulatedRequest(
        request, responseHTML: page.replacingOccurrences(of: "vk-build", with: UUID().uuidString))
    } else {
      web.load(request)
    }
  }
  func webView(
    _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url else {
      decisionHandler(.cancel)
      return
    }
    if Rehearsal.active && (url.host != address.host || url.port != address.port || url.scheme != address.scheme) {
      decisionHandler(.cancel)
      return
    }
    if action.shouldPerformDownload && url.scheme == "blob" {
      decisionHandler(.download)
      return
    }
    if address != Address.personal && url == Address.personal && action.sourceFrame.isMainFrame {
      decisionHandler(.cancel)
      NotificationCenter.default.post(name: .showPersonal, object: self)
      return
    }
    if address == Address.personal && url.path == "/" && url.query == nil
      && url.host == address.host
    {
      decisionHandler(.cancel)
      connectingLocal = true
      return
    }
    if url.scheme == address.scheme && url.host == address.host && url.port == address.port {
      if address == Address.personal && action.navigationType == .reload {
        decisionHandler(.cancel)
        load()
        return
      }
      decisionHandler(.allow)
      return
    }
    decisionHandler(.cancel)
    if let host = url.host, url == Address.team(host) {
      NotificationCenter.default.post(
        name: .connectTeam, object: self, userInfo: ["host": host])
    } else if action.navigationType == .linkActivated && url.scheme == "https" {
      NSWorkspace.shared.open(url)
    }
  }
  func webView(
    _ view: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload
  ) {
    download.delegate = files
  }
  func webView(
    _ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void
  ) {
    files.open(parameters, completion: completionHandler)
  }
  func webView(
    _ view: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping @MainActor @Sendable (Bool) -> Void
  ) {
    guard review.section == nil else { completionHandler(false); return }
    review.show(.draft, title: "Unsaved draft", detail: message) { completionHandler($0 == 1) }
  }
  func webView(
    _ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    let cause = error as NSError
    if cause.domain == NSURLErrorDomain && cause.code == NSURLErrorCancelled { return }
    let message = error.localizedDescription
    guard address != Address.personal, signOutRetry == nil,
      cause.domain == NSURLErrorDomain,
      [NSURLErrorNetworkConnectionLost, NSURLErrorCannotConnectToHost,
       NSURLErrorTimedOut, NSURLErrorNotConnectedToInternet].contains(cause.code)
    else { failure = message; return }

    // Revocation can clear the workspace just as the server restarts. Only
    // retry a cleared document, always with a fresh GET of the configured root.
    signOutRetry = Task { [weak self, weak view] in
      guard let view else { return }
      let cleared = try? await view.evaluateJavaScript(
        "typeof ending === 'boolean' && ending && document.body.childElementCount === 0")
      guard !Task.isCancelled, !view.isLoading else { return }
      guard cleared as? Bool == true else { self?.failure = message; return }
      try? await Task.sleep(for: .seconds(1))
      guard let self, !Task.isCancelled, !view.isLoading, failure == nil else { return }
      view.load(URLRequest(url: address))
    }
  }
  func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    signOutRetry?.cancel()
    signOutRetry = nil
  }
  func webViewWebContentProcessDidTerminate(_ view: WKWebView) {
    failure = "The workspace closed unexpectedly. Reopen it to recover saved work."
  }
}

struct ClientView: NSViewRepresentable {
  let web: WKWebView
  func makeNSView(context: Context) -> WKWebView { web }
  func updateNSView(_ view: WKWebView, context: Context) {}
}

struct ActiveWorkspace: FocusedValueKey {
  typealias Value = Workspace
}
extension FocusedValues {
  var activeWorkspace: Workspace? {
    get { self[ActiveWorkspace.self] }
    set { self[ActiveWorkspace.self] = newValue }
  }
}
struct BoardCommands: Commands {
  @FocusedValue(\.activeWorkspace) private var workspace
  @Environment(\.openWindow) private var openWindow
  var body: some Commands {
    CommandGroup(replacing: .newItem) {
      Button("New Task") {
        workspace?.boardCommand("new")
      }.keyboardShortcut("n").disabled(workspace == nil)
      Button("Open Task Link…") {
        workspace?.taskLink = ""
        workspace?.linkError = nil
        workspace?.showingTaskLink = true
      }.disabled(workspace == nil)
      Button("Personal Board") { openWindow(id: "personal") }.keyboardShortcut("1")
      Button("Connect to Local Server…") { workspace?.connectingLocal = true }
        .keyboardShortcut("2").disabled(workspace == nil)
      Button("Connect to Team…") { workspace?.connecting = true }
        .keyboardShortcut("k", modifiers: [.command, .shift]).disabled(workspace == nil)
    }
    CommandGroup(replacing: .help) {
      if UpdateCheck.channel == "direct" {
        Button("Check GitHub for Updates…") {
          guard let review = workspace?.review, review.section == nil else { return }
          Task {
            await UpdateCheck.check(prompt: { release, installed in
              guard review.section == nil else { return .alertSecondButtonReturn }
              return await withCheckedContinuation { continuation in
                review.show(.update, title: "VERITAS \(release.tag_name) is available",
                  detail: "You have \(installed). Review the release on GitHub and back up your board before upgrading.") { choice in
                  continuation.resume(returning: choice == 1 ? .alertFirstButtonReturn :
                    choice == 2 ? .alertThirdButtonReturn : .alertSecondButtonReturn)
                }
              }
            }, notify: { title, detail in
              if review.section == nil { review.show(.notice, title: title, detail: detail) }
            })
          }
        }.disabled(workspace == nil)
      } else if UpdateCheck.channel == "store" {
        Button("Open App Store for Updates") { UpdateCheck.openStore() }
      }
      Button("VERITAS Support") { openWindow(id: "support") }
      Button("Privacy Policy") { openWindow(id: "privacy") }
    }
    CommandMenu("Workspace") {
      ForEach(["My Work", "Inbox", "Library", "Reports", "Settings"], id: \.self) { title in
        Button(title) {
          let action = title == "My Work" ? "mine" : title.lowercased()
          workspace?.boardCommand("go:" + action)
        }.disabled(workspace == nil)
      }
      Divider()
      Button("Ask AI…") {
        workspace?.web.evaluateJavaScript("openPersonalAgent()")
      }.keyboardShortcut("j", modifiers: [.command, .shift])
        .disabled(workspace?.address != Address.personal)
      Button("Disconnect OpenAI") { workspace?.personalAgent.disconnect() }
        .disabled(workspace?.address != Address.personal)
      Button("Erase Personal Board…", role: .destructive) { workspace?.confirmingErase = true }
        .disabled(workspace?.address != Address.personal || workspace?.erasing == true)
    }
  }
}
struct Board: View {
  @StateObject var workspace: Workspace
  @AppStorage("legacyMigrationNoticeSeen") private var migrationNoticeSeen = false
  @Environment(\.openWindow) private var openWindow

  var body: some View {
    WorkspaceLayout(workspace: workspace, review: workspace.review) {
      if let failure = workspace.failure {
        ContentUnavailableView {
          Label("Cannot open workspace", systemImage: "network.slash")
        } description: {
          Text(failure)
          if let port = workspace.localPort {
            Text("Check that your VERITAS server is running on this Mac on port \(port).")
            Button("Change port") { workspace.connectingLocal = true }
          } else if workspace.address != Address.personal {
            Text("Check Tailscale and the team server address.")
          }
        } actions: {
          Button("Try again") { workspace.load() }
        }
      } else {
        VStack(spacing: 0) {
          // Keep the notice on the board's drawing surface, even during window restoration.
          if workspace.offerMigration && !migrationNoticeSeen {
            MigrationNotice(later: {
              workspace.offerMigration = false
            }, dismiss: { migrationNoticeSeen = true })
          }
          ClientView(web: workspace.web)
            .onDisappear { workspace.codingTask.cancel() }
        }
      }
    }
    .frame(minWidth: 720, minHeight: 480)
    .navigationTitle(
      workspace.address == Address.personal
        ? "VERITAS — Personal"
        : workspace.localPort.map { "VERITAS — Local server · \($0)" } ?? workspace.address.host ?? "VERITAS"
    )
    .focusedSceneValue(\.activeWorkspace, workspace)
    .onOpenURL { url in
      guard !Rehearsal.active, Address.taskFragment(url) != nil else { return }
      workspace.taskLink = url.absoluteString
      workspace.linkError = nil
      workspace.showingTaskLink = true
    }
    #if DEBUG
      .onAppear {
        if workspace.address == Address.personal,
          ProcessInfo.processInfo.arguments.contains("--verify"),
          let port = ProcessInfo.processInfo.environment["VK_VERIFY_PORT"],
          Address.local(port) != nil
        {
          openWindow(id: "local", value: port)
        }
      }
    #endif
    .toolbar {
      Button {
        workspace.connectingLocal = true
      } label: {
        Label("Connect to local server", systemImage: "desktopcomputer")
          .foregroundStyle(Color(nsColor: .labelColor))
      }
      .help("Open a local VERITAS server and its AI agents")
      Button {
        workspace.connecting = true
      } label: {
        Label("Connect to team", systemImage: "network")
          .foregroundStyle(Color(nsColor: .labelColor))
      }
      .help("Connect to a Tailscale workspace")

    }
    .onReceive(NotificationCenter.default.publisher(for: NSWindow.willCloseNotification)) { note in
      guard let window = note.object as? NSWindow, window === workspace.web.window else { return }
      workspace.endPage(clearSessionKey: true)
    }
    .onReceive(NotificationCenter.default.publisher(for: .showPersonal, object: workspace)) { _ in
      openWindow(id: "personal")
    }
    .onReceive(NotificationCenter.default.publisher(for: .connectTeam, object: workspace)) { note in
      if let host = note.userInfo?["host"] as? String {
        workspace.enteredHost = host
        workspace.connecting = true
      }
    }

  }
}
extension Notification.Name {
  static let showPersonal = Notification.Name("VERITAS.ShowPersonal")
  static let connectTeam = Notification.Name("VERITAS.Connect")
}
final class AppDelegate: NSObject, NSApplicationDelegate {
  func applicationWillFinishLaunching(_ notification: Notification) {
    // Rehearsals and agent tools can launch the executable directly, bypassing Finder.
    guard let file = Bundle.main.object(forInfoDictionaryKey: "CFBundleIconFile") as? String,
      let url = Bundle.main.resourceURL?.appendingPathComponent(file),
      let icon = NSImage(contentsOf: url), icon.isValid
    else { return }
    // AppKit displays a custom Dock image at full size. Preserve the system inset.
    let tile = NSImage(size: NSSize(width: 1024, height: 1024))
    tile.lockFocus()
    icon.draw(in: NSRect(x: 100, y: 100, width: 824, height: 824))
    tile.unlockFocus()
    NSApp.applicationIconImage = tile
  }
}

@main
struct Veritas: App {
  @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate

  init() {
    if ProcessInfo.processInfo.arguments.contains("--verify-keychain") {
      guard CloudAccount.verifyRestart() else { exit(1) }
      print("Keychain rehearsal passed", ProcessInfo.processInfo.arguments[3])
      exit(0)
    }
  }

  // SwiftUI can restore server windows from an earlier run. Only the
  // loopback fixture requested for this check may connect during verification.
  private func allowsServerWindow(_ port: String? = nil) -> Bool {
    if Rehearsal.active { return false }
    #if DEBUG
      if ProcessInfo.processInfo.arguments.contains("--verify") {
        guard let port, port == ProcessInfo.processInfo.environment["VK_VERIFY_PORT"] else {
          print("Skipped unrelated server window during verification.")
          return false
        }
      }
    #endif
    return true
  }

  var body: some Scene {
    Window("VERITAS", id: "personal") {
      Board(workspace: Workspace(address: Address.personal))
    }.defaultSize(width: 1240, height: 800)
      .commands { BoardCommands() }
    Window("VERITAS Support", id: "support") {
      HelpPage(name: "index").frame(minWidth: 360, minHeight: 320)
    }.defaultSize(width: 720, height: 660)
    Window("Privacy Policy", id: "privacy") {
      HelpPage(name: "privacy").frame(minWidth: 360, minHeight: 320)
    }.defaultSize(width: 720, height: 660)
    WindowGroup("Local Server", id: "local", for: String.self) { $port in
      if let port, allowsServerWindow(port), let url = Address.local(port) {
        Board(workspace: Workspace(address: url))
      } else {
        Text("Choose File → Connect to Local Server.")
      }
    }.defaultSize(width: 1240, height: 800)
    WindowGroup("Team", id: "team", for: String.self) { $host in
      if let host, allowsServerWindow(), let url = Address.team(host) {
        Board(workspace: Workspace(address: url))
      } else {
        Text("Open a team from your personal board.")
      }
    }.defaultSize(width: 1240, height: 800)
  }
}
