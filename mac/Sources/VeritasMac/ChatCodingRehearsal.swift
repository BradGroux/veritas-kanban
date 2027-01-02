#if DEBUG
import WebKit

/// Runs only in the disposable, ad hoc signed debug bundle staged by the fixture.
@MainActor enum ChatCodingRehearsal {
  static var active: Bool {
    Rehearsal.codingCheck && CommandLine.arguments.contains("--isolated-action")
      && CommandLine.arguments.contains("--chat-coding-check")
      && Bundle.main.bundleIdentifier?.range(
        of: "^io\\.digitalmeld\\.veritas\\.codingfixture\\.[a-f0-9]{32}$",
        options: .regularExpression) != nil
  }

  struct Failure: Error { let step: String }

  static func run(_ web: WKWebView, window: NSWindow) async throws {
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    // Observe the closed review in its own WebKit world. Clicking still goes
    // through AppKit and the real review checks Event.isTrusted.
    _ = try await web.callAsyncJavaScript("""
      const attach = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function(options) {
        const root = attach.call(this, options);
        if (this.parentNode === null) globalThis.fixtureReview = root;
        return root;
      };
      """, arguments: [:], in: nil, contentWorld: AssignmentReview.world)

    for scenario in ["cancel", "mismatch", "complete"] {
      let step = try await web.callAsyncJavaScript("""
        const pause = () => new Promise(r => setTimeout(r, 50));
        const title = 'Coding bridge fixture: ' + scenario;
        go('project');
        await pause();
        const create = document.querySelector('header [data-a="new"], [data-a="new"]');
        if (!create) return 'find task creation: ' + page + ' ' + p + '/' + db.projects.length;
        create.click();
        const field = document.querySelector('.screen [name=title]');
        if (!field) return 'open task creation';
        field.value = title;
        field.dispatchEvent(new Event('input', {bubbles:true}));
        document.querySelector('.screen .primary').click();
        for (let i = 0; i < 100; i++) {
          const created = db.tasks.find(t => t.title === title);
          if (created && !saving && !queued) {
            openTask(created.id);
            document.querySelector('header .chat-launch').click();
            const handoff = document.querySelector('.chat-panel [data-a="chatCoding"]');
            if (!handoff) return 'find Chat assignment';
            handoff.click();
            const picker = document.querySelector('#coding-provider');
            if (task()?.id !== created.id || taskSection !== 'Run' || !picker
              || document.querySelector('.chat-panel')) return 'open matching task Run';
            picker.value = 'codex-sdk';
            document.querySelector('#coding-test').value = 'node';
            document.querySelector('[data-a=assignCoding]').click();
            return 'ok';
          }
          await pause();
        }
        return 'save fixture task';
        """, arguments: ["scenario": scenario], in: nil, contentWorld: .page)
      guard step as? String == "ok" else {
        throw Failure(step: step as? String ?? "Open task Chat")
      }
      try await decide(web, window: window, scenario: scenario)
      let result = try await web.callAsyncJavaScript("""
        const pause = () => new Promise(r => setTimeout(r, 50));
        for (let i = 0; i < 200 && (codingJob || saving || queued); i++) await pause();
        if (codingJob || saving || queued || failed) return 'save assignment evidence';
        const title = 'Coding bridge fixture: ' + scenario;
        const row = (await api('state')).shared.tasks.find(t => t.title === title);
        if (!row || row.bin || row.s !== 0 || row.decision) return 'preserve task state';
        const sources = row.sources || [];
        if (scenario !== 'complete') {
          if (sources.length || row.output) return 'discard unapproved evidence';
          const reason = scenario === 'cancel' ? /no task was sent/i : /did not match/i;
          return reason.test(codingOutcome) ? 'ok' : 'confirm refusal: ' + codingOutcome;
        }
        const patch = sources.find(f => f.name.endsWith('.patch'));
        const log = sources.find(f => f.name.endsWith('.txt'));
        const decodedLog = log ? new TextDecoder().decode(Uint8Array.from(atob(log.bytes), c => c.charCodeAt(0))) : '';
        if (sources.length !== 2 || !patch || !log || !row.output?.includes(patch.name)
           || !row.output.includes(log.name) || !atob(patch.bytes).includes('+price * quantity')
           || !decodedLog.includes('node --test · exit 0')
           || !decodedLog.includes('fixture verifies multiplication')) return 'read verified evidence: ' + (codingOutcome || sources.length + ' files');
        return 'ok';
        """, arguments: ["scenario": scenario], in: nil, contentWorld: .page)
      guard result as? String == "ok" else {
        throw Failure(step: result as? String ?? "Read saved result")
      }
    }
    try Rehearsal.emit(["schema": "veritas-mac-chat-coding-fixture-v1",
      "checks": ["cancel-before-dispatch", "reject-wrong-attempt", "save-verified-evidence"]])
  }

  private static func decide(_ web: WKWebView, window: NSWindow, scenario: String) async throws {
    let coordinates = try await web.callAsyncJavaScript("""
      const pause = () => new Promise(r => setTimeout(r, 50));
      for (let i = 0; i < 160; i++) {
        const root = globalThis.fixtureReview;
        const panel = root?.querySelector('[aria-label="Review assignment"]');
        if (panel?.isConnected) {
          const expected = ['Codex SDK', 'fixture-checkout', 'node --test'];
          if (!expected.every(value => panel.textContent.includes(value))
              || !panel.textContent.includes('Coding bridge fixture: ' + scenario)) return null;
          const key = scenario === 'cancel' ? 'Cancel' : 'Assign and run';
          const button = [...panel.querySelectorAll('button')].find(item => item.textContent === key);
          button.scrollIntoView({block:'center'});
          const rect = button.getBoundingClientRect();
          return [rect.x + rect.width / 2, rect.y + rect.height / 2];
        }
        await pause();
      }
      return null;
      """, arguments: ["scenario": scenario], in: nil, contentWorld: AssignmentReview.world)
    guard let point = coordinates as? [Double], point.count == 2,
      window.isKeyWindow, web.window === window else {
      throw Failure(step: "Show native confirmation for \(scenario)")
    }
    let y = web.isFlipped ? point[1] : web.bounds.height - point[1]
    let location = web.convert(NSPoint(x: point[0], y: y), to: nil)
    for kind in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
      guard let event = NSEvent.mouseEvent(with: kind, location: location, modifierFlags: [],
        timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber,
        context: nil, eventNumber: 0, clickCount: 1, pressure: 1) else {
        throw Failure(step: "Send native click")
      }
      window.sendEvent(event)
    }
  }
}
#endif
