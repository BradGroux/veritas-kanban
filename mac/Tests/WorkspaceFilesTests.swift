// Run from mac with
// cat Sources/VeritasMac/WorkspaceFiles.swift Tests/WorkspaceFilesTests.swift | swift -swift-version 6 -
import AppKit
import WebKit

// Real WebKit in an invisible, nonpersistent view. No installed app or file chooser is opened.
@MainActor final class FileProbe: NSObject, WKNavigationDelegate, WKUIDelegate {
  let folder = (ProcessInfo.processInfo.environment["VERITAS_TEST_VOLUME"].map {
    URL(fileURLWithPath: $0, isDirectory: true)
  } ?? FileManager.default.temporaryDirectory).appendingPathComponent(UUID().uuidString)
  let page: WKWebView
  let address = URL(string: "https://personal.veritas.invalid/?personal")!
  var pending = 0, peak = 0, failures = 0
  var selected: [String] = []
  var imported = ""
  var folderResult = ""
  lazy var files = WorkspaceFiles(select: { @MainActor [unowned self] selection in
    await select(selection)
  }, failed: { [unowned self] in failures += 1 })
  func select(_ selection: WorkspaceFiles.Selection) async -> [URL]? {
    pending += 1
    peak = max(peak, pending)
    defer { pending -= 1 }
    try? await Task.sleep(for: .milliseconds(160))
    switch selection {
    case .save(let name):
      selected.append(name)
      return name == "cancel.txt" ? nil : [folder.appendingPathComponent(name)]
    case .open(_, true):
      return [folder.appendingPathComponent("Sources")]
    case .open(let multiple, false):
      precondition(multiple)
      return ["guide.json", "demo.mp4"].map { folder.appendingPathComponent($0) }
    }
  }

  override init() {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .nonPersistent()
    page = WKWebView(frame: NSRect(x: 0, y: 0, width: 500, height: 500), configuration: config)
    super.init()
    try! FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
    page.navigationDelegate = self
    page.uiDelegate = self
    try! Data("original".utf8).write(to: folder.appendingPathComponent("guide.json"))
    page.loadSimulatedRequest(URLRequest(url: address), responseHTML: """
      <input type="file" multiple id="clip">
      <input type="file" webkitdirectory multiple id="sources">
      <script>
      function save(name, type) {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob(['test-' + name], {type}));
        a.download = name;
        a.click();
      }
      </script>
      """)
  }

  func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    _ = Task { @MainActor in
      for (name, type) in [("demo.mp4", "video/mp4"), ("cancel.txt", "text/plain"),
        ("guide.json", "application/json"), ("demo.txt", "text/plain"),
        ("recordings.vkclips", "application/octet-stream")]
      {
        _ = try await view.evaluateJavaScript("save('\(name)','\(type)')")
        try await Task.sleep(for: .milliseconds(40))
      }
      _ = try await view.evaluateJavaScript("document.getElementById('clip').click()")
      for _ in 0..<60 {
        try await Task.sleep(for: .milliseconds(100))
        if let result = try await view.callAsyncJavaScript("""
          const files = [...document.getElementById('clip').files];
          return (await Promise.all(files.map(f => f.text()))).sort().join(',');
          """, arguments: [:], in: nil, contentWorld: .page) as? String, !result.isEmpty {
          imported = result
          break
        }
      }
      let nested = folder.appendingPathComponent("Sources/Pricing")
      try FileManager.default.createDirectory(at: nested, withIntermediateDirectories: true)
      try Data("annual".utf8).write(to: nested.appendingPathComponent("rates.md"))
      _ = try await view.evaluateJavaScript("document.getElementById('sources').click()")
      for _ in 0..<40 {
        try await Task.sleep(for: .milliseconds(100))
        if let result = try await view.callAsyncJavaScript("""
          const files = [...document.getElementById('sources').files];
          if (files.length !== 1) return '';
          return files[0].webkitRelativePath + ':' + await files[0].text();
          """, arguments: [:], in: nil, contentWorld: .page) as? String, !result.isEmpty {
          try FileManager.default.removeItem(at: folder.appendingPathComponent("Sources"))
          folderResult = result
          break
        }
      }
    }
  }

  func webView(_ view: WKWebView, decidePolicyFor action: WKNavigationAction,
               decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
    if action.shouldPerformDownload && action.request.url?.scheme == "blob" {
      decisionHandler(.download)
      return
    }
    decisionHandler(action.request.url == address ? .allow : .cancel)
  }
  func webView(_ view: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
    download.delegate = files
  }
  func webView(_ view: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
               initiatedByFrame frame: WKFrameInfo,
               completionHandler: @escaping @MainActor @Sendable ([URL]?) -> Void) {
    files.open(parameters, completion: completionHandler)
  }

  func checkChangedFile() throws {
    let url = folder.appendingPathComponent("original.json")
    try Data("original".utf8).write(to: url)
    defer { try? FileManager.default.removeItem(at: url) }
    var stage: URL!
    do {
      let replacement = try WorkspaceFiles.Replacement(url)
      stage = replacement.staged
      let device = FileAttributeKey.systemNumber
      let source = try FileManager.default.attributesOfFileSystem(forPath: stage.deletingLastPathComponent().path)
      let destination = try FileManager.default.attributesOfFileSystem(forPath: folder.path)
      precondition(source[device] != nil && source[device] as? NSNumber == destination[device] as? NSNumber)
      try Data("recording".utf8).write(to: stage)
      try Data("changed during save".utf8).write(to: url)
      do {
        try replacement.commit()
        preconditionFailure("A changed file was replaced")
      } catch CocoaError.fileWriteFileExists {}
    }
    let retained = try String(contentsOf: url, encoding: .utf8)
    precondition(retained == "changed during save" && !FileManager.default.fileExists(atPath: stage.path))
    precondition(!FileManager.default.fileExists(atPath: stage.deletingLastPathComponent().path))
    print("Concurrent edit preserved and replacement directory removed")
  }

  func report() -> Bool {
    defer { try? FileManager.default.removeItem(at: folder) }
    try! checkChangedFile()
    print("Picker order", selected, "peak", peak, "failures", failures, "import", imported, "folder", folderResult)
    let list = try! FileManager.default.contentsOfDirectory(atPath: folder.path).sorted()
    print("Saved", list)
    return list == ["demo.mp4", "demo.txt", "guide.json", "recordings.vkclips"]
      && folderResult == "Sources/Pricing/rates.md:annual"
      && list.allSatisfy { name in
        (try? String(contentsOf: folder.appendingPathComponent(name), encoding: .utf8)) == "test-" + name
      } && selected == ["demo.mp4", "cancel.txt", "guide.json", "demo.txt", "recordings.vkclips"] && peak == 1 && failures == 0 && imported == "test-demo.mp4,test-guide.json"
  }
}

NSApplication.shared.setActivationPolicy(.prohibited)
let probe = FileProbe()
let deadline = Date().addingTimeInterval(10)
while Date() < deadline && probe.folderResult.isEmpty { RunLoop.current.run(until: Date().addingTimeInterval(0.1)) }
if !probe.report() { exit(1) }
