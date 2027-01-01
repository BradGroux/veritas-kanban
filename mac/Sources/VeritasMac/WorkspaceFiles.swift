import AppKit
import WebKit

// A board can offer a movie and its guide in quick succession. Present one
// system chooser at a time, including imports, and finish every callback.
@MainActor final class WorkspaceFiles: NSObject, WKDownloadDelegate {
  private var pending: [@MainActor () async -> Void] = []
  private var active = false
  private var replacements: [ObjectIdentifier: Replacement] = [:]
  enum Selection {
    case save(String)
    case open(multiple: Bool, directories: Bool)
  }

  private let select: @MainActor (Selection) async -> [URL]?
  private let failed: @MainActor () -> Void

  init(select: @escaping @MainActor (Selection) async -> [URL]? = WorkspaceFiles.choose,
       failed: @escaping @MainActor () -> Void) {
    self.select = select
    self.failed = failed
  }

  private static func choose(_ selection: Selection) async -> [URL]? {
    switch selection {
    case .save(let name):
      let panel = NSSavePanel()
      panel.nameFieldStringValue = name
      guard await panel.begin() == .OK, let url = panel.url else { return nil }
      return [url]
    case .open(let multiple, let directories):
      let panel = NSOpenPanel()
      panel.canChooseDirectories = directories
      panel.canChooseFiles = !directories
      panel.allowsMultipleSelection = multiple
      guard await panel.begin() == .OK else { return nil }
      return panel.urls
    }
  }

  private func enqueue(_ action: @escaping @MainActor () async -> Void) {
    pending.append(action)
    guard !active else { return }
    active = true
    Task {
      while !pending.isEmpty { await pending.removeFirst()() }
      active = false
    }
  }

  func open(_ parameters: WKOpenPanelParameters, completion: @escaping @MainActor @Sendable ([URL]?) -> Void) {
    let selection = Selection.open(multiple: parameters.allowsMultipleSelection,
                                   directories: parameters.allowsDirectories)
    enqueue { [self] in completion(await select(selection)) }
  }

  // WKDownload requires a destination that does not exist. If the user
  // confirmed Replace, leave the original in place until WebKit finishes.
  final class Replacement {
    let original: URL
    let staged: URL
    let identity: URLResourceValues
    static let keys: Set<URLResourceKey> = [
      .isRegularFileKey, .fileResourceIdentifierKey, .contentModificationDateKey, .fileSizeKey
    ]

    init(_ url: URL) throws {
      original = url
      identity = try url.resourceValues(forKeys: Self.keys)
      guard identity.isRegularFile == true, identity.fileResourceIdentifier != nil else {
        throw CocoaError(.fileWriteNoPermission)
      }
      // Atomic replacement needs both files on the destination volume.
      // Ask macOS for a unique directory without needing access to sibling files.
      let directory = try FileManager.default.url(
        for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: url, create: true)
      staged = directory.appendingPathComponent(UUID().uuidString)
    }

    deinit {
      try? FileManager.default.removeItem(at: staged)
      _ = rmdir(staged.deletingLastPathComponent().path)
    }

    func commit() throws {
      var url = original
      url.removeAllCachedResourceValues()
      let current = try url.resourceValues(forKeys: Self.keys)
      guard identity.fileResourceIdentifier?.isEqual(current.fileResourceIdentifier) == true,
        current.contentModificationDate == identity.contentModificationDate,
        current.fileSize == identity.fileSize
      else { throw CocoaError(.fileWriteFileExists) }
      _ = try FileManager.default.replaceItemAt(original, withItemAt: staged)
    }
  }

  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse,
    suggestedFilename: String, completionHandler: @escaping @MainActor @Sendable (URL?) -> Void
  ) {
    enqueue { [self] in
      let name = (suggestedFilename as NSString).lastPathComponent
      guard let url = await select(.save(name))?.first else { completionHandler(nil); return }
      guard FileManager.default.fileExists(atPath: url.path) else { completionHandler(url); return }
      do {
        let replacement = try Replacement(url)
        replacements[ObjectIdentifier(download)] = replacement
        completionHandler(replacement.staged)
      } catch {
        completionHandler(nil)
        failed()
      }
    }
  }

  func downloadDidFinish(_ download: WKDownload) {
    guard let replacement = replacements.removeValue(forKey: ObjectIdentifier(download)) else { return }
    do {
      try replacement.commit()
    } catch {
      failed()
    }
  }

  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    replacements.removeValue(forKey: ObjectIdentifier(download))
    if (error as? URLError)?.code != .cancelled { failed() }
  }
}
