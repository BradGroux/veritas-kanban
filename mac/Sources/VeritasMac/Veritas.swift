import SwiftUI
import WebKit

enum Address {
  static let personal = URL(string: "https://personal.veritas.invalid/?personal")!
  static var initial: URL {
    #if DEBUG
      if ProcessInfo.processInfo.arguments.contains("--verify"),
        let value = ProcessInfo.processInfo.environment["VK_VERIFY_PORT"], let port = UInt16(value),
        port > 1024
      {
        return URL(string: "http://127.0.0.1:\(port)/")!
      }
    #endif
    return personal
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
  let web: WKWebView
  let address: URL
  @Published var connecting = false
  @Published var enteredHost = ""
  @Published var failure: String?
  init(address: URL) {
    self.address = address
    let configuration = WKWebViewConfiguration()
    #if DEBUG
      if ProcessInfo.processInfo.arguments.contains("--verify") {
        configuration.websiteDataStore = .nonPersistent()
      }
    #endif
    web = WKWebView(frame: .zero, configuration: configuration)
    super.init()
    web.uiDelegate = self
    web.navigationDelegate = self
    load()
    #if DEBUG
      if ProcessInfo.processInfo.arguments.contains("--verify") {
        Task { await verify() }
      }
    #endif
  }
  #if DEBUG
    private func verify() async {
      guard Address.team("board.example.ts.net")?.absoluteString == "https://board.example.ts.net/",
        Address.team("http://a.b.ts.net") == nil,
        Address.team("https://a.b.ts.net@bad.example") == nil,
        Address.team("a.b.ts.net/path") == nil
      else { exit(2) }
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
  func load() {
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
    if action.shouldPerformDownload && url.scheme == "blob" {
      decisionHandler(.download)
      return
    }
    if address == Address.personal && url.path == "/" && url.query == nil
      && url.host == address.host
    {
      decisionHandler(.cancel)
      connecting = true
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
        name: .connectTeam, object: host, userInfo: ["source": address.host ?? ""])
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
    if (error as NSError).code != NSURLErrorCancelled { failure = error.localizedDescription }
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
        workspace?.web.evaluateJavaScript("document.querySelector('header [data-a=new]')?.click()")
      }.keyboardShortcut("n").disabled(workspace == nil)
      Button("Personal Board") { openWindow(id: "personal") }.keyboardShortcut("1")
      Button("Connect to Team…") { workspace?.connecting = true }
        .keyboardShortcut("k", modifiers: [.command, .shift]).disabled(workspace == nil)
    }
    CommandMenu("Workspace") {
      ForEach(["My Work", "Inbox", "Library", "Reports", "Settings"], id: \.self) { title in
        Button(title) {
          let action = title == "My Work" ? "mine" : title.lowercased()
          workspace?.web.evaluateJavaScript(
            "document.querySelector('aside [data-a=\(action)]')?.click()")
        }.disabled(workspace == nil)
      }
    }
  }
}
struct Board: View {
  @StateObject var workspace: Workspace
  @Environment(\.openWindow) private var openWindow

  var body: some View {
    Group {
      if let failure = workspace.failure {
        ContentUnavailableView {
          Label("Cannot open workspace", systemImage: "network.slash")
        } description: {
          Text(failure)
          Text("For a team workspace, check Tailscale and the server address.")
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
        ? "VERITAS — Personal" : workspace.address.host ?? "VERITAS"
    )
    .focusedSceneValue(\.activeWorkspace, workspace)
    .toolbar {
      Button {
        workspace.connecting = true
      } label: {
        Label("Connect to team", systemImage: "network")
      }
      .help("Connect to a Tailscale workspace")

    }
    .onReceive(NotificationCenter.default.publisher(for: .connectTeam)) { note in
      if let host = note.object as? String,
        workspace.address.host == note.userInfo?["source"] as? String
      {
        workspace.enteredHost = host
        workspace.connecting = true
      }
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
  static let connectTeam = Notification.Name("VERITAS.Connect")
}
@main
struct Veritas: App {
  var body: some Scene {
    Window("VERITAS", id: "personal") {
      Board(workspace: Workspace(address: Address.initial))
    }.defaultSize(width: 1240, height: 800)
      .commands { BoardCommands() }
    WindowGroup("Team", id: "team", for: String.self) { $host in
      if let host, let url = Address.team(host) {
        Board(workspace: Workspace(address: url))
      } else {
        Text("Open a team from your personal board.")
      }
    }.defaultSize(width: 1240, height: 800)
  }
}
