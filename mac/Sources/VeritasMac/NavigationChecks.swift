#if DEBUG
import WebKit

extension Workspace {
  // Only called in the disposable --verify store, after creating one task.
  func verifyNavigation(_ id: Int) async throws {
    let modes = ["overview", "plan", "run", "results", "history"]
    let tabs = [
      ("Overview", ["work"]),
      ("Plan", ["details", "progress", "dependencies", "observations"]),
      ("Run", ["workflow", "access", "agent"]),
      ("Git", ["git"]),
      ("Results", ["work-products", "changes", "attachments", "verification", "evidence", "review"]),
      ("History", ["edits", "timeline", "metrics"]),
    ]
    let presets = ["board-only", "agent-ready", "solo-coding", "pm-orchestration",
      "qa-review", "research", "operations", "advanced", "custom"]
    var checked = 0
    for preset in presets {
      let saved = try await web.callAsyncJavaScript(
        """
        chooseProductMode(preset);
        for (let i=0; i<100; i++) {
          await new Promise(r => setTimeout(r, 30));
          if (!saving && !queued && !failed) return db.productMode.selectedMode === preset;
        }
        return false;
        """, arguments: ["preset": preset], in: nil, contentWorld: .page)
      guard saved as? Bool == true else { print("Preset failed", preset); exit(11) }
      for mode in modes {
        for (section, items) in [(mode.capitalized, [""])] + tabs {
          for tab in items {
            let query = "mode=\(mode)" + (tab.isEmpty ? "" : "&tab=\(tab)")
            let hidden = preset == "board-only" && ["Run", "Git"].contains(section)
            let expected = hidden ? "Overview" : section
            // Keep the last fragment until dispatch. Repeated history.replaceState
            // calls in a tight loop hit WebKit’s history mutation limit.
            _ = try await web.evaluateJavaScript("go('project', 0, 0, true)")
            guard let url = URL(string: "veritas://task/VK-\(id)?\(query)"),
              await openTaskURL(url)
            else { print("Dispatch failed", preset, query); exit(11) }
            let result = try await web.callAsyncJavaScript(
              """
              for (let i=0; i<100; i++) {
                if (page === 'task' && task()?.id === id && document.querySelector('.detail h1'))
                  return taskSection === expected && (!hidden ||
                    (!document.querySelector('vk-attempts, #coding-provider') &&
                     document.querySelector('#toast').textContent.includes('Board only')));
                await new Promise(r => setTimeout(r, 20));
              }
              return false;
              """, arguments: ["id": id, "expected": expected, "hidden": hidden],
              in: nil, contentWorld: .page)
            guard result as? Bool == true else {
              let actual = try await web.evaluateJavaScript("[page, taskSection, location.hash].join(' ')")
              print("Wrong destination", preset, query, actual ?? "unknown")
              exit(11)
            }
            checked += 1
            // Pace actual fragment navigations below the WebKit rate limit.
            try await Task.sleep(for: .milliseconds(350))
          }
        }
      }
    }
    guard checked == 855 else { exit(11) }
    print("Verified", checked, "native task links across all nine presets.")
  }
}
#endif
