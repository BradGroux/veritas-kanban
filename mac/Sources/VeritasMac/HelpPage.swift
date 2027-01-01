import SwiftUI
import WebKit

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
    var openExternal: (URL) -> Void = { NSWorkspace.shared.open($0) }

    func webView(
      _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
      decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
      if action.navigationType == .linkActivated, let url = action.request.url,
        url.scheme == "mailto" || url.scheme == "https"
      {
        decisionHandler(.cancel)
        openExternal(url)
      } else {
        decisionHandler(.allow)
      }
    }
  }
}
