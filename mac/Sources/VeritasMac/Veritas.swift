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
final class Workspace: NSObject, ObservableObject, WKNavigationDelegate, WKUIDelegate,
  WKDownloadDelegate
{
  let codingTask = CodingTask()
  let personalAgent = PersonalAgent()
  let web: WKWebView
  let address: URL
  var localPort: Int? {
    address.host == "127.0.0.1" ? address.port : nil
  }
  @Published var enteredPort = "7030"
  @Published var connectingLocal = false
  @Published var connecting = false
  @Published var enteredHost = ""
  private var signOutRetry: Task<Void, Never>?
  @Published var failure: String?
  @Published var confirmingErase = false
  @Published var finalErase = false
  @Published var offerMigration = false
  @Published private(set) var erasing = false

  func erasePersonalBoard() async {
    guard address == Address.personal, !erasing else { return }
    codingTask.cancel()
    personalAgent.reset(clearSessionKey: true)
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
    } else {
      configuration.userContentController.addUserScript(WKUserScript(
        source: "window.veritasServerWindow = true",
        injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }
    web = WKWebView(frame: .zero, configuration: configuration)
    super.init()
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
      print("Personal workspace link opened the local server sheet.")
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
            guard (try? await web.evaluateJavaScript("!window.webkit?.messageHandlers?.personalAgent && !window.webkit?.messageHandlers?.codingTask")) as? Bool == true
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
            // Inspect local choices without opening a repository or contacting a provider.
            let routing = """
              const panel = document.createElement("div");
              panel.innerHTML = codingControls(db.tasks[0], false);
              const menu = panel.querySelector("#coding-provider");
              const options = Array.from(menu.options, option => option.value);
              // Build 7 also offered Claude Code. Only the previous client may include it.
              const profiles = previous ? options.filter(id => id !== "claude-code") : options;
              if (!session.personal || profiles.length !== supported.length ||
                  new Set(options).size !== options.length || !supported.every(id => profiles.includes(id)) ||
                  !chatProviders().includes("OpenAI") || codingJob)
                return null;
              return JSON.stringify([profiles, menu.value, chatProviders(), preferredAgent(),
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
                    const plan = await browserBoard.preview(new Blob([JSON.stringify(file)]),session);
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
  @Published var showingTaskLink = false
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
    let result = try? await web.callAsyncJavaScript(
      """
      if (typeof openTaskLink !== "function" || !document.querySelector("header") ||
          document.querySelector(".screen, dialog[open]") || saving || queued || failed) return false;
      if (location.hash === fragment) openTaskLink();
      else location.hash = fragment;
      return true;
      """, arguments: ["fragment": fragment], in: nil, contentWorld: .page)
    return result as? Bool == true
  }

  func load() {
    signOutRetry?.cancel()
    signOutRetry = nil
    failure = nil
    codingTask.cancel()
    personalAgent.reset(clearSessionKey: false)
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
    download.delegate = self
  }
  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse,
    suggestedFilename: String, completionHandler: @escaping @MainActor @Sendable (URL?) -> Void
  ) {
    let panel = NSSavePanel()
    panel.nameFieldStringValue = (suggestedFilename as NSString).lastPathComponent
    panel.begin { result in completionHandler(result == .OK ? panel.url : nil) }
  }
  func webView(
    _ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void
  ) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.begin { result in completionHandler(result == .OK ? panel.urls : nil) }
  }
  func webView(
    _ view: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping @MainActor @Sendable (Bool) -> Void
  ) {
    let alert = NSAlert()
    alert.messageText = message
    alert.addButton(withTitle: "Stay")
    alert.addButton(withTitle: "Leave")
    completionHandler(alert.runModal() == .alertSecondButtonReturn)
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

struct HelpPage: NSViewRepresentable {
  let name: String
  func makeNSView(context: Context) -> WKWebView {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    config.defaultWebpagePreferences.allowsContentJavaScript = false
    let view = WKWebView(frame: .zero, configuration: config)
    view.navigationDelegate = context.coordinator
    if let url = Bundle.main.url(forResource: name, withExtension: "html", subdirectory: "Help") {
      view.loadFileURL(url, allowingReadAccessTo: url.deletingLastPathComponent())
    } else {
      view.loadHTMLString(
        "<p>Get support in <a href='https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a'>GitHub Q&amp;A</a>.</p>",
        baseURL: nil)
    }
    return view
  }
  func updateNSView(_ view: WKWebView, context: Context) {}
  func makeCoordinator() -> Coordinator { Coordinator() }
  final class Coordinator: NSObject, WKNavigationDelegate {
    func webView(
      _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
      decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
      if action.navigationType == .linkActivated, let url = action.request.url,
        url.scheme == "mailto" || url.absoluteString == "https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a"
      {
        decisionHandler(.cancel)
        NSWorkspace.shared.open(url)
      } else {
        decisionHandler(.allow)
      }
    }
  }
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
        workspace?.web.evaluateJavaScript("document.querySelector('header [data-a=new]')?.click()")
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
        Button("Check GitHub for Updates…") { Task { await UpdateCheck.check() } }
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
          workspace?.web.evaluateJavaScript(
            "document.querySelector('aside [data-a=\(action)]')?.click()")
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
    Group {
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
        ClientView(web: workspace.web)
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
    .sheet(isPresented: $workspace.showingTaskLink) {
      VStack(alignment: .leading, spacing: 16) {
        Text("Open task link").font(.title2.bold())
        Text(workspace.address == Address.personal
          ? "Look up this task on your personal board."
          : "Look up this task in " + workspace.address.absoluteString)
        TextField("veritas://task/…", text: $workspace.taskLink).textFieldStyle(.roundedBorder)
        if let error = workspace.linkError { Text(error) }
        HStack {
          Spacer()
          Button("Cancel") { workspace.showingTaskLink = false }.keyboardShortcut(.cancelAction)
          Button("Open") {
            guard let url = URL(string: workspace.taskLink), Address.taskFragment(url) != nil else {
              workspace.linkError = "Enter a valid VERITAS task link."
              return
            }
            Task {
              if await workspace.openTaskURL(url) { workspace.showingTaskLink = false }
              else { workspace.linkError = "Open your board and finish any pending edits first." }
            }
          }.keyboardShortcut(.defaultAction)
        }
      }.padding(24).frame(width: 440)
    }
    .onAppear {
      #if DEBUG
        if workspace.address == Address.personal,
          ProcessInfo.processInfo.arguments.contains("--verify"),
          let port = ProcessInfo.processInfo.environment["VK_VERIFY_PORT"],
          Address.local(port) != nil
        {
          openWindow(id: "local", value: port)
          return
        }
      #endif
      guard !Rehearsal.active, workspace.address == Address.personal, !migrationNoticeSeen,
        !ProcessInfo.processInfo.arguments.contains("--verify"),
        NSWorkspace.shared.urlForApplication(withBundleIdentifier: "io.digitalmeld.veritas-kanban") != nil
      else { return }
      workspace.offerMigration = true
    }
    .alert("Earlier Veritas Kanban installation found", isPresented: $workspace.offerMigration) {
      Button("Review migration guide") {
        if let url = URL(string: "https://github.com/BradGroux/veritas-kanban/blob/main/docs/MIGRATION.md") {
          NSWorkspace.shared.open(url)
        }
      }
      Button("Don’t remind me") { migrationNoticeSeen = true }
      Button("Later", role: .cancel) {}
    } message: {
      Text("Your earlier workspace stays separate. Back it up in 6.4, then choose Projects → Migrate from 6.4 to preview tasks. Keep the original for history, attachments and settings.")
    }
    .alert("Do you have a backup of this Mac’s personal board?", isPresented: $workspace.confirmingErase) {
      Button("Cancel", role: .cancel) {}
      Button("I checked my backup") { workspace.finalErase = true }
      Button("Continue without a backup", role: .destructive) { workspace.finalErase = true }
    } message: {
      Text("To keep your work, cancel and export a backup in Settings. Verify it in a separate workspace before erasing this board.")
    }
    .alert("Erase the personal board on this Mac?", isPresented: $workspace.finalErase) {
      Button("Cancel", role: .cancel) {}
      Button("Erase Personal Board", role: .destructive) {
        Task { await workspace.erasePersonalBoard() }
      }
    } message: {
      Text(
        "This permanently removes all personal projects, tasks, chats, drafts and settings in this app. Team workspaces and exported files stay intact. You can’t undo this."
      )
    }
    .toolbar {
      Button {
        workspace.connectingLocal = true
      } label: {
        Label("Connect to local server", systemImage: "desktopcomputer")
      }
      .help("Open a local VERITAS server and its AI agents")
      Button {
        workspace.connecting = true
      } label: {
        Label("Connect to team", systemImage: "network")
      }
      .help("Connect to a Tailscale workspace")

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
    .sheet(isPresented: $workspace.connectingLocal) {
      VStack(alignment: .leading, spacing: 16) {
        Label("Connect to local server", systemImage: "desktopcomputer").font(.title2.bold())
        Text("Start VERITAS on this Mac, then enter its port. Sign in as the server owner to use configured AI agents in Chat and Run.")
        TextField("Port", text: $workspace.enteredPort).textFieldStyle(.roundedBorder)
        if let url = Address.local(workspace.enteredPort) {
          Text(url.absoluteString).font(.body.monospaced())
        } else {
          Text("Enter a port from 1 to 65535.").foregroundStyle(.secondary)
        }
        Text("Only connect to a server you trust. Your offline board stays separate.")
        HStack {
          Spacer()
          Button("Cancel") { workspace.connectingLocal = false }.keyboardShortcut(.cancelAction)
          Button("Connect") {
            guard Address.local(workspace.enteredPort) != nil else { return }
            workspace.connectingLocal = false
            openWindow(id: "local", value: workspace.enteredPort)
          }.keyboardShortcut(.defaultAction).disabled(Address.local(workspace.enteredPort) == nil)
        }
      }.padding(24).frame(width: 440)
    }
    .sheet(isPresented: $workspace.connecting) {
      VStack(alignment: .leading, spacing: 16) {
        Label("Connect to a team", systemImage: "network").font(.title2.bold())
        Text(
          "Connect this Mac to Tailscale, then enter your team’s private VERITAS address. Your personal board stays on this Mac."
        )
        TextField("board.example.ts.net", text: $workspace.enteredHost).textFieldStyle(
          .roundedBorder)
        if !workspace.enteredHost.isEmpty && Address.team(workspace.enteredHost) == nil {
          Text("Enter a Tailscale hostname without a path or port.").foregroundStyle(.secondary)
        }
        HStack {
          Spacer()
          Button("Cancel") { workspace.connecting = false }.keyboardShortcut(.cancelAction)
          Button("Connect") {
            if let url = Address.team(workspace.enteredHost) {
              workspace.connecting = false
              openWindow(id: "team", value: url.absoluteString)
            }
          }.keyboardShortcut(.defaultAction).disabled(Address.team(workspace.enteredHost) == nil)
        }
      }.padding(24).frame(width: 440)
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
      if !Rehearsal.active, let port, let url = Address.local(port) {
        Board(workspace: Workspace(address: url))
      } else {
        Text("Choose File → Connect to Local Server.")
      }
    }.defaultSize(width: 1240, height: 800)
    WindowGroup("Team", id: "team", for: String.self) { $host in
      if !Rehearsal.active, let host, let url = Address.team(host) {
        Board(workspace: Workspace(address: url))
      } else {
        Text("Open a team from your personal board.")
      }
    }.defaultSize(width: 1240, height: 800)
  }
}
