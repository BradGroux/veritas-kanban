import WebKit

// No remote control, injected code, caller-selected profile or file output.
// This dedicated data store is never used for normal app windows.
@MainActor enum Rehearsal {
  static let active = CommandLine.arguments.contains("--rehearse-release")
  static var codingCheck: Bool {
    active && address == Address.personal && CommandLine.arguments.contains("--coding-check")
  }
  static let store = UUID(uuidString: "80E131EC-0438-458E-A2E5-E6B433680F0A")!
  static var address: URL {
    if let raw = ProcessInfo.processInfo.environment["VK_REHEARSAL_PORT"], let port = UInt16(raw),
      port > 1024
    {
      return URL(string: "http://127.0.0.1:\(port)/")!
    }
    return Address.personal
  }
  static func emit(_ data: [String: Any]) throws {
    var bytes = try JSONSerialization.data(withJSONObject: data)
    bytes.append(10)
    try FileHandle.standardOutput.write(contentsOf: bytes)
  }
  static func nativeAppearance(_ window: NSWindow) -> String {
    switch window.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) {
    case .aqua: return "light"
    case .darkAqua: return "dark"
    default: return "unknown"
    }
  }
  static func run(_ workspace: Workspace) async {
    do {
      let web = workspace.web
      let profile = web.configuration.websiteDataStore
      let args = CommandLine.arguments
      let dark = args.contains("--dark")
      let size = NSSize(width: args.contains("--minimum") ? 1180 : 1700, height: 760)
      let server = workspace.address != Address.personal
      let projects = args.contains("--project-restart")
      guard !projects || (!server && !codingCheck) else { exit(20) }
      let team = args.contains("--team-recovery")
      guard !team || (server && !codingCheck) else { exit(20) }
      let gallery = args.contains("--store-gallery")
      guard !gallery || (server && !team && !projects && !args.contains("--resume-rehearsal"))
      else { exit(20) }
      let resource = gallery ? "StoreGallery" : team ? "TeamRecovery" : projects ? "ProjectRestart" : "Rehearsal"
      guard server ? !profile.isPersistent : profile.identifier == store,
        let script = Bundle.main.url(forResource: resource, withExtension: "js")
      else { exit(20) }
      let source = try String(contentsOf: script, encoding: .utf8)
      let resume = args.contains("--resume-rehearsal")
      if !resume {
        await profile.removeData(
          ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
      }
      for _ in 0..<100 where web.window == nil { try await Task.sleep(for: .milliseconds(50)) }
      guard let window = web.window else { exit(21) }
      // The page sets its board theme. Leave native controls in the system appearance.
      window.setContentSize(size)
      try await Task.sleep(for: .milliseconds(200))
      window.setContentSize(
        NSSize(width: size.width, height: size.height + size.height - web.bounds.height))
      // The board defers refreshes while WebKit reports a hidden document.
      if gallery || team || (!server && !codingCheck && !projects) {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
      }
      if gallery {
        window.setFrame(NSRect(origin: window.frame.origin, size: NSSize(width: 1440, height: 900)), display: true)
        window.center()
      }
      if server {
        guard let token = ProcessInfo.processInfo.environment["VK_REHEARSAL_SESSION"],
          let cookie = HTTPCookie(properties: [
            .domain: "127.0.0.1", .path: "/", .name: "vk7", .value: token,
          ])
        else { exit(27) }
        await profile.httpCookieStore.setCookie(cookie)
      }
      if team {
        let observer = WKUserScript(source: """
          const watchLoading = new MutationObserver(() => {
            if (document.querySelector('#app .gate[role=status]')?.textContent.includes('Loading workspace')) {
              window.sawWorkspaceLoading = true;
              watchLoading.disconnect();
            }
          });
          watchLoading.observe(document, {childList:true, subtree:true});
          """, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        web.configuration.userContentController.addUserScript(observer)
      }
      workspace.load()
      for _ in 0..<150 {
        if (try? await web.evaluateJavaScript(
          "!!document.querySelector('main header') && typeof db !== 'undefined'")) as? Bool == true
        {
          break
        }
        try await Task.sleep(for: .milliseconds(100))
      }
      if args.contains("--verify-personal") {
        let bundle = Bundle.main
        guard !server, !projects, !codingCheck, !CloudRehearsal.live, CloudRehearsal.id == nil,
          !args.contains("--verify-interactions"), !args.contains("--verify-commands"),
          let file = bundle.url(forResource: "PersonalChecks", withExtension: "js"),
          let identifier = bundle.bundleIdentifier,
          let version = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String,
          let revision = bundle.object(forInfoDictionaryKey: "VeritasSourceRevision") as? String,
          let channel = bundle.object(forInfoDictionaryKey: "VeritasChannel") as? String,
          let raw = bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String,
          let build = Int(raw)
        else { exit(20) }
        let result = try await web.callAsyncJavaScript(
          String(contentsOf: file, encoding: .utf8), arguments: ["dark": dark, "resume": resume],
          in: nil, contentWorld: .page)
        guard var row = result as? [String: Any],
          row["checks"] as? [String] == ["brief", "self", "apply", "planner", "plan-export", "plan-import"]
        else { exit(72) }
        row["bundle"] = identifier
        row["version"] = version
        row["revision"] = revision
        row["channel"] = channel == "store" ? "testflight" : channel
        row["build"] = build
        row["dark"] = dark
        row["resume"] = resume
        try emit(row)
        exit(0)
      }
      if args.contains("--verify-interactions") {
        guard !server, !resume, !projects, !codingCheck, !CloudRehearsal.live,
          CloudRehearsal.id == nil,
          let file = Bundle.main.url(forResource: "InteractionChecks", withExtension: "js")
        else { exit(20) }
        let result = try await web.callAsyncJavaScript(
          String(contentsOf: file, encoding: .utf8), arguments: ["dark": dark],
          in: nil, contentWorld: .page)
        guard let rows = result as? [[String: Any]] else { exit(71) }
        try emit(["dark": dark, "checks": rows])
        let ids = rows.compactMap { $0["id"] as? Int }
        exit(rows.count == 9 && ids == Array(1...9) &&
          rows.allSatisfy { $0["passed"] as? Bool == true } ? 0 : 71)
      }
      if args.contains("--verify-commands") {
        guard !server, !resume, !projects, !codingCheck, !CloudRehearsal.live, CloudRehearsal.id == nil else { exit(20) }
        try await commands(workspace, window: window, dark: dark)
        exit(0)
      }
      if args.contains("--live-cloud") || CloudRehearsal.codex {
        guard !server, CloudRehearsal.live, CloudAccount.load() == nil,
          let script = Bundle.main.url(forResource: "LiveCloud", withExtension: "js")
        else { exit(20) }
        let result = try await web.callAsyncJavaScript(
          String(contentsOf: script, encoding: .utf8), arguments: ["viaCodex": CloudRehearsal.codex], in: nil, contentWorld: .page)
        guard result as? String == "verified", CloudAccount.load() == nil else {
          print("Live check failed", result as? String ?? "No result")
          exit(41)
        }
        print("Verified two saved task replies, unchanged task and cancellation.", CloudRehearsal.codex ? "ChatGPT via Codex" : "OpenAI API and disconnect")
        exit(0)
      }
      if args.contains("--cloud-settings") {
        guard !server, CloudRehearsal.id != nil else { exit(20) }
        try await CloudRehearsal.run(workspace)
      }
      if args.contains("--pi-check") {
        guard !server && !resume && !codingCheck && !projects else { exit(20) }
        let result = try? await web.callAsyncJavaScript(
          """
          const pause = () => new Promise(resolve=>setTimeout(resolve,100));
          document.querySelector('[data-a=new]').click();
          await pause();
          const title = document.querySelector('.screen [name=title]');
          title.value = 'Mac recovery check';
          title.dispatchEvent(new Event('input',{bubbles:true}));
          document.querySelector('.screen .primary').click();
          for(let i=0;i<100;i++){
            await pause();
            if(!saving && !queued && !failed && db.tasks.some(t=>t.title===title.value)) break;
          }
          go("settings");
          const button = document.querySelector('[data-a="checkPersonalPi"]');
          if (!button) return "No Pi settings";
          const defaults = chatProviders().join();
          button.click();
          for(let i=0;i<180 && button.disabled;i++) await pause();
          if(chatProviders().join()!==defaults) return "Default changed";
          if (!personalPiModel) return document.getElementById("pi-result").textContent;
          const target = db.tasks.find(t=>t.title==='Mac recovery check');
          const before=JSON.stringify(target);
          openTask(target.id);
          switchSection('Run');
          document.querySelector('[data-a=askTask]').click();
          const picker = document.querySelector('.agent-choice');
          picker.value = "Pi";
          if(picker.value!=="Pi") return "Missing picker";
          picker.dispatchEvent(new Event('change', {bubbles:true}));
          const form=picker.form;
          form.elements.text.value="What is the title of the linked task? Answer with its title.";
          form.elements.text.dispatchEvent(new Event('input',{bubbles:true}));
          form.requestSubmit();
          await pause();
          if(!form.querySelector(".cloud-preview[open] pre")?.innerText.includes(target.title) ||
            selectedChat()?.pending) return "Preview failed";
          form.requestSubmit();
          for(let i=0;i<700;i++){
            await pause();
            const c=selectedChat();
            if(c?.notice) return c.notice;
            if(c?.messages.at(-1)?.role==="assistant"){
              await savingDone;
              if(JSON.stringify(task())!==before) return "Task changed";
              const saved=await api("state");
              const reply=saved.shared.chats.find(x=>x.id===c.id)?.messages.at(-1);
              return reply?.role==="assistant" && reply.body===c.messages.at(-1).body &&
                reply.body.includes(target.title) ? "verified" : "Missing saved result";
            }
          }
          return "No reply";
          """, arguments: [:], in:nil, contentWorld:.page)
        guard result as? String == "verified" else {
          print("Pi verification failed", result ?? "Script error")
          exit(21)
        }
        print("Pi task review preview, saved reply and unchanged task passed.")
        exit(0)
      }
      #if DEBUG
        if ChatCodingRehearsal.active {
          try await ChatCodingRehearsal.run(web, window: window)
          exit(0)
        }
      #endif
      if codingCheck {
        let agent =
          args.first(where: { $0.hasPrefix("--provider=") }).map { String($0.dropFirst(11)) }
          ?? "codex-cli"
        let row = try await web.callAsyncJavaScript(
          """
          const wait = () => new Promise(r=>setTimeout(r,100));
          document.querySelector('[data-a=new]').click();
          await wait();
          const title = document.querySelector('.screen [name=title]');
          title.value = 'In price.cjs multiply unit price by quantity. Do not change tests.';
          title.dispatchEvent(new Event('input',{bubbles:true}));
          document.querySelector('.screen .primary').click();
          for(let i=0;i<100;i++){
            await wait();
            if(!saving && !queued && !failed && db.tasks.some(t=>t.title===title.value)) break;
          }
          const task = db.tasks.find(t=>t.title===title.value);
          openTask(task.id);
          switchSection('Run');
          const picker = document.querySelector('#coding-provider');
          const reject = reason => ({agent,passed:false,reason});
          if(!picker) return reject('missing picker');
          picker.value = agent;
          if(!picker.value) return reject('unknown profile');
          document.querySelector('[data-a=assignCoding]').click();
          await wait();
          while(codingJob || saving || queued) await wait();
          const saved = (await api('state')).shared.tasks.find(t=>t.id===task.id);
          if(!saved || saved.bin || saved.title!==title.value || saved.s!==0 || saved.decision)
            return reject('task changed');
          const patch = saved.sources?.find(f=>f.name.endsWith('.patch'));
          const log = saved.sources?.find(f=>f.name.endsWith('.txt'));
          if(!patch || !log) return reject(codingOutcome ? codingFailureCode(codingOutcome) : 'missing results');
          const changes = atob(patch.bytes), output=atob(log.bytes);
          const passed = saved.sources.length===2 && patch.name.startsWith(agent+'-') && log.name===patch.name.slice(0,-6)+'.txt'
            && changes.startsWith('diff --git a/price.cjs b/price.cjs') &&
            !changes.includes('price.test.cjs') && changes.split('diff --git ').length===2 &&
            output.includes('node --test') && output.includes('exit 0') &&
            output.includes('multiple units') && output.includes('empty order') &&
            saved.output.includes(patch.name) && saved.output.includes(log.name) && !failed;
          return passed ? {agent,passed} : reject('unverified evidence');
          """, arguments: ["agent": agent], in: nil, contentWorld: .page)
        guard let result = row as? [String: Any] else { exit(30) }
        try emit(result)
        exit(result["passed"] as? Bool == true ? 0 : 31)
      }
      if projects && args.contains("--project-link") {
        guard resume, try await workspace.verifyProjectLink() else { exit(35) }
        try emit(["state": "Opened Launch notes in Results from Home"])
        try emit(["done": true])
        exit(0)
      }
      for step in 0..<60 {
        guard web.url?.host == workspace.address.host, web.url?.port == workspace.address.port
        else { exit(22) }
        let result = try await web.callAsyncJavaScript(
          source,
          arguments: ["step": step, "dark": dark, "resume": resume, "server": server], in: nil,
          contentWorld: .page)
        guard let row = result as? [String: Any] else { exit(23) }
        if row["done"] as? Bool == true {
          if team {
            try emit(row)
            exit(0)
          }
          if resume && !server && !projects {
            try await controls(workspace, window, size, dark)
          }
          if server {
            _ = try await web.evaluateJavaScript(
              "action('logout');document.querySelector('[data-confirm-exit]').click()")
            for _ in 0..<80 {
              if (try? await web.evaluateJavaScript(
                "!!document.querySelector('.gate [name=password]')")) as? Bool == true
              {
                try emit(row)
                exit(0)
              }
              try await Task.sleep(for: .milliseconds(100))
            }
            exit(30)
          }
          try emit(row)
          exit(0)
        }
        if let error = row["error"] {
          print(error)
          exit(24)
        }
        if gallery {
          guard let name = row["state"] as? String, let boardDark = row["dark"] as? Bool else { exit(23) }
          try await Task.sleep(for: .milliseconds(600))
          try emit([
            "state": name, "window": window.windowNumber, "dark": boardDark,
            "nativeAppearance": nativeAppearance(window),
          ])
          try await Task.sleep(for: .seconds(2))
        } else if projects || team {
          try emit(row)
          if team && row["state"] as? String == "remove" {
            // Revocation reloads the document and destroys pending JS callbacks.
            for _ in 0..<240 {
              try await Task.sleep(for: .milliseconds(100))
              if (try? await web.evaluateJavaScript(
                """
                !!document.querySelector('.gate [name=password]') &&
                  !document.querySelector('.chat-panel') &&
                  !document.body.innerText.includes('Check deployment')
                """
              )) as? Bool == true {
                try emit(["state": "signed out", "done": true])
                exit(0)
              }
            }
            exit(36)
          }
        } else {
          try await snapshot(web, window, size, row)
        }
      }
    } catch { print(error) }
    exit(26)
  }
  static func controls(_ workspace: Workspace, _ window: NSWindow, _ size: NSSize, _ dark: Bool)
    async throws
  {
    let web = workspace.web
    let args: [String: Any] = ["w": Int(size.width), "h": Int(size.height), "dark": dark]
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    window.makeFirstResponder(web)
    // SwiftUI routes commands to the focused scene. Never dispatch into another window.
    func waitForFocus() async throws {
      let limit = ContinuousClock.now + .seconds(10)
      while !window.isKeyWindow || !NSApp.isActive {
        guard ContinuousClock.now < limit else {
          print("Command-N rehearsal interrupted before dispatch. Keep VERITAS in the foreground.")
          exit(37)
        }
        try await Task.sleep(for: .milliseconds(100))
      }
    }
    try await waitForFocus()
    try await Task.sleep(for: .milliseconds(650))
    _ = try await web.evaluateJavaScript("go('project');true")
    // SwiftUI can publish a key window before its scene commands are enabled.
    // A disabled menu item can consume the shortcut without running its action.
    let readyBy = ContinuousClock.now + .seconds(10)
    while true {
      try await waitForFocus()
      let menu = NSApp.mainMenu?.items.compactMap(\.submenu).first {
        $0.item(withTitle: "New Task") != nil
      }
      if let menu {
        menu.delegate?.menuNeedsUpdate?(menu)
        menu.update()
      }
      if let item = menu?.item(withTitle: "New Task"), item.isEnabled, item.action != nil,
        window.isKeyWindow, NSApp.isActive { break }
      guard ContinuousClock.now < readyBy else {
        print("New Task unavailable in the focused workspace.")
        exit(31)
      }
      try await Task.sleep(for: .milliseconds(100))
    }
    guard
      let key = NSEvent.keyEvent(
        with: .keyDown, location: .zero, modifierFlags: .command, timestamp: 0,
        windowNumber: window.windowNumber, context: nil, characters: "n",
        charactersIgnoringModifiers: "n",
        isARepeat: false, keyCode: 45), NSApp.mainMenu?.performKeyEquivalent(with: key) == true
    else { exit(31) }
    // Dispatch the shortcut once. Wait for WebKit to render the form before capturing it.
    let deadline = ContinuousClock.now + .seconds(5)
    while try await web.evaluateJavaScript("!!document.querySelector('.screen [name=title]')")
      as? Bool != true
    {
      if ContinuousClock.now >= deadline {
        print("New Task did not open", window.isKeyWindow, NSApp.isActive)
        exit(32)
      }
      try await Task.sleep(for: .milliseconds(100))
    }
    var info = args
    info["state"] = "header-controls"
    info["heading"] = "New task"
    try await snapshot(web, window, size, info)
    _ = try await web.evaluateJavaScript("action('close');true")
    workspace.confirmingErase = true
    try await Task.sleep(for: .milliseconds(500))
    guard workspace.review.visible, workspace.confirmingErase, window.attachedSheet == nil else { exit(33) }
    workspace.review.finish()
    try await Task.sleep(for: .milliseconds(450))
    guard window.attachedSheet == nil, !workspace.erasing,
      try await web.evaluateJavaScript(
        "db.tasks.some(t=>t.title==='Check pagination on the final page')") as? Bool == true
    else { exit(34) }
    info["state"] = "confirmation"
    info["heading"] = "Erase cancelled"
    try await snapshot(web, window, size, info)
  }
  static func snapshot(
    _ web: WKWebView, _ window: NSWindow, _ size: NSSize, _ fields: [String: Any]
  ) async throws {
    var row = fields
    let config = WKSnapshotConfiguration()
    config.snapshotWidth = NSNumber(value: Double(size.width / window.backingScaleFactor))
    let image = try await web.takeSnapshot(configuration: config)
    guard let tiff = image.tiffRepresentation,
      let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:])
    else { exit(25) }
    row["nativeAppearance"] = nativeAppearance(window)
    row["image"] = png.base64EncodedString()
    try emit(row)
  }
}
