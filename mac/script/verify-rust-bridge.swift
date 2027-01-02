import AppKit
import WebKit

/// A small, nonpersistent fixture. Both pages are supplied in memory. The
/// off-origin page and the inline child never contact their URL's host.
@main
struct VerifyRustBridge {
  @MainActor static func main() async {
    _ = NSApplication.shared.setActivationPolicy(.prohibited)
    let controller = WKUserContentController()
    let core = RustPersonalCore()
    core.install(controller)
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    configuration.userContentController = controller
    let web = WKWebView(frame: .zero, configuration: configuration)
    do {
      let personal = URL(string: "https://personal.veritas.invalid/?personal")!
      web.loadSimulatedRequest(URLRequest(url: personal), responseHTML: "<body id='personal'></body>")
      guard await loaded(web, id: "personal") else { throw Verification.failed }
      let personalTest = try await web.callAsyncJavaScript(
        """
        const handler = webkit.messageHandlers.veritasCore;
        const ping = JSON.parse(await handler.postMessage('{"version":1,"action":"ping"}'));
        const child = document.createElement('iframe');
        document.body.append(child);
        const denied = await new Promise(resolve => {
          const timer = setTimeout(() => resolve(false), 2000);
          window.addEventListener('message', event => {
            if (event.source === child.contentWindow && event.data === 'subframe rejected') {
              clearTimeout(timer);
              resolve(true);
            }
          }, {once:true});
          const script = child.contentDocument.createElement('script');
          script.textContent = `
            window.webkit.messageHandlers.veritasCore.postMessage('{"version":1,"action":"ping"}')
              .then(() => parent.postMessage('subframe accepted','*'),
                () => parent.postMessage('subframe rejected','*'));
          `;
          child.contentDocument.body.append(script);
        });
        return ping.ok && denied;
        """, arguments: [:], in: nil, contentWorld: .page
      )
      guard personalTest as? Bool == true else { throw Verification.failed }
      core.reset()
      let other = URL(string: "https://workshop.fixture.invalid/?personal")!
      web.loadSimulatedRequest(URLRequest(url: other), responseHTML: "<body id='other'></body>")
      guard await loaded(web, id: "other") else { throw Verification.failed }
      let denied = try await web.callAsyncJavaScript(
        """
        try {
          await webkit.messageHandlers.veritasCore.postMessage('{"version":1,"action":"ping"}');
          return false;
        } catch { return true; }
        """, arguments: [:], in: nil, contentWorld: .page
      )
      guard denied as? Bool == true else { throw Verification.failed }
      print("Verified the Rust bridge accepts only the Personal Board top frame.")
    } catch {
      print("Rust bridge origin or frame verification failed.")
      exit(1)
    }
  }

  private enum Verification: Error { case failed }

  @MainActor private static func loaded(_ web: WKWebView, id: String) async -> Bool {
    for _ in 0..<100 {
      if (try? await web.evaluateJavaScript("document.body?.id") as? String) == id { return true }
      try? await Task.sleep(for: .milliseconds(25))
    }
    return false
  }
}
