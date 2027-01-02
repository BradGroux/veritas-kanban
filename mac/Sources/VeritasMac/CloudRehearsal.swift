import WebKit

// Disposable Personal Board. Only the operator can approve a live request.
@MainActor enum CloudRehearsal {
  static let codex = Array(CommandLine.arguments.dropFirst()) == ["--rehearse-release", "--live-codex"]
  static let live = codex || Array(CommandLine.arguments.dropFirst()) == ["--rehearse-release", "--live-cloud"]
  static let id: UUID? = {
    let args = CommandLine.arguments
    guard args.count == 5, args[1] == "--rehearse-release", args[2] == "--cloud-settings"
    else { return nil }
    return UUID(uuidString: args[3])
  }()
  static var phase: String { CommandLine.arguments.last ?? "" }
  static var preview: String?
  static var configured = false

  static func exercise(_ review: WorkspaceReview) {
    guard let id else { return }
    if review.section == .key {
      guard !configured, !review.remember, review.secret.isEmpty else { exit(31) }
      configured = true
      review.secret = "fictional-" + id.uuidString + phase
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
        guard review.section == .key && review.visible else { exit(42) }
        if phase == "cancel" { review.finish(); return }
        review.remember = phase == "remember"
        review.saveKey()
      }
    } else if review.section == .send {
      guard preview == nil, review.allowFollow, !review.follow else { exit(32) }
      preview = review.detail
      DispatchQueue.main.async { review.finish() }
    }
  }

  static func run(_ workspace: Workspace) async throws {
    let web = workspace.web
    guard let id, ["remember", "cancel", "session", "forget"].contains(phase) else { exit(33) }
    let saved = "fictional-" + id.uuidString + "remember"
    let expectKey = phase != "remember"
    guard CloudAccount.load() == (expectKey ? saved : nil) else { exit(34) }
    let result = try await web.callAsyncJavaScript("""
      const pause = () => new Promise(resolve => setTimeout(resolve, 60));
      const q = selector => document.querySelector(selector);
      visitSettings("agents", "");
      const settings = action => q('[data-a="cloudKey:' + action + '"]');
      if (await cloudControl("ready") !== expectKey) return false;
      // Observe the actual click handler's promise, including a cancelled replacement.
      const original = manageCloud;
      let completion;
      try {
        manageCloud = action => (completion = original(action));
        settings(phase === "forget" ? "disconnect" : "configure").click();
        if (!completion || (await completion) !== (phase !== "cancel")) return false;
      } finally {
        manageCloud = original;
      }
      if (phase === "forget") return !await cloudControl("ready");
      if (!await cloudControl("ready")) return false;
      if (phase !== "session") return true;
      openPersonalAgent();
      const picker = q(".agent-choice");
      picker.value = "OpenAI";
      picker.dispatchEvent(new Event("change", {bubbles:true}));
      const form = q('[data-form="chat"]');
      const field = form.elements.text;
      field.value = "Which project is open?";
      field.dispatchEvent(new Event("input", {bubbles:true}));
      form.querySelector(".cloud-preview").open = true;
      const preview = form.querySelector(".cloud-preview pre");
      for (let i = 0; i < 100 && !preview.textContent.includes(field.value); i++) await pause();
      const shown = preview.textContent;
      if (!shown.includes(field.value)) return false;
      form.requestSubmit();
      for (let i = 0; i < 120; i++) {
        await pause();
        const chat = selectedChat();
        if (chat?.notice === "Request cancelled." && !chat.pending &&
            !chat.messages.some(m => m.role === "assistant")) return shown;
      }
      return false;
      """, arguments: ["phase": phase, "expectKey": expectKey], in: nil, contentWorld: .page)
    guard configured == (phase != "forget") else { exit(44) }
    guard CloudAccount.load() == (phase == "remember" || phase == "cancel" ? saved : nil)
    else { exit(35) }
    if phase == "session" {
      guard let preview, result as? String == preview else { exit(36) }
    } else if result as? Bool != true { exit(37) }
    let snapshot = try await web.callAsyncJavaScript("""
      await savingDone;
      const backup = await browserBoard.backup(session);
      if (backup.blob) await browserBoard.preview(backup.blob, session);
      if (!backup.state || !backup.sha256) return null;
      return JSON.stringify([backup, localStorage, sessionStorage, document.body.innerText]);
      """, arguments: [:], in: nil, contentWorld: .page)
    guard let serialized = snapshot as? String,
      !serialized.localizedCaseInsensitiveContains(id.uuidString) else { exit(39) }
    if phase == "session" {
      // Demand a new JavaScript context before asking the native bridge again.
      _ = try await web.evaluateJavaScript("window.beforeReload = true")
      workspace.load()
      for _ in 0..<120 {
        try await Task.sleep(for: .milliseconds(100))
        let loaded = try? await web.evaluateJavaScript(
          "!window.beforeReload && !!document.querySelector('main header') && typeof db !== 'undefined'")
        if loaded as? Bool == true { break }
      }
      let ready = try await web.callAsyncJavaScript(
        "return !window.beforeReload && await cloudControl('ready')",
        arguments: [:], in: nil, contentWorld: .page)
      guard ready as? Bool == true, CloudAccount.load() == nil else { exit(40) }
    }
    if phase == "cancel" || phase == "session" {
      // Verify both retention choices through the real erase path on the disposable board.
      guard Rehearsal.active, web.configuration.websiteDataStore.identifier == Rehearsal.store
      else { exit(45) }
      _ = try await web.evaluateJavaScript("localStorage.setItem('eraseMarker', 'present')")
      await workspace.erasePersonalBoard()
      guard workspace.failure == nil else { exit(46) }
      var loaded = false
      for _ in 0..<120 {
        try await Task.sleep(for: .milliseconds(100))
        if (try? await web.evaluateJavaScript(
          "!!document.querySelector('main header') && !localStorage.getItem('eraseMarker')"
        )) as? Bool == true {
          loaded = true
          break
        }
      }
      guard loaded else { exit(47) }
      let ready = try await web.callAsyncJavaScript(
        "return await cloudControl('ready')", arguments: [:], in: nil, contentWorld: .page)
      guard ready as? Bool == (phase == "cancel"),
        CloudAccount.load() == (phase == "cancel" ? saved : nil) else { exit(48) }
    }
    print("Cloud settings passed", phase)
    exit(0)
  }
}
