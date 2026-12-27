import SwiftUI
import WebKit

// Each window owns its decisions. Only native controls can read the secret or approve a send.
@MainActor final class WorkspaceReview: ObservableObject {
  enum Section: Equatable {
    case key, send, backup, erase, local, team, link, update, notice, draft
  }
  @Published private(set) var section: Section?
  @Published var error: String?
  @Published var secret = ""
  @Published var remember = false
  @Published var follow = false
  private(set) var title = ""
  private(set) var detail = ""
  private(set) var allowFollow = false
  private var answer: ((Int) -> Void)?
  private(set) var request: String?
  var visible = false
  @Published var boardMode: ColorScheme?
  @Published var accent = Color(hex: 0x345ae0)

  func finish(_ choice: Int = 0) {
    let callback = answer
    answer = nil
    visible = false
    secret = ""
    replacement = nil
    remember = false
    title = ""
    detail = ""
    error = nil
    follow = false
    allowFollow = false
    request = nil
    section = nil
    callback?(choice)
  }

  func show(_ next: Section, title: String = "", detail: String = "", id: String? = nil,
            follow: Bool = false, reply: ((Int) -> Void)? = nil) {
    finish()
    self.title = title
    self.detail = detail
    request = id
    allowFollow = follow
    answer = reply
    section = next
  }

  func toggle(_ next: Section, _ value: Bool) {
    if value { show(next) } else if section == next { finish() }
  }

  func saveKey() {
    let key = secret.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !key.isEmpty else { error = "Enter your OpenAI API key."; return }
    guard CloudAccount.store(remember ? key : nil) else {
      error = Self.storageError
      return
    }
    replacement?(key)
    finish(1)
  }
  static let storageError = "Keychain couldn’t update the key. Check Keychain Access and try again. The previous key may still be saved."
  var replacement: ((String) -> Void)?

  func consent() { finish(follow && allowFollow ? 2 : 1) }
}

private struct ActionStyle: ButtonStyle {
  let color: Color?
  @Environment(\.isEnabled) var enabled
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.font(.system(size: 14, weight: .medium))
      .padding(.horizontal, 12).frame(minHeight: 36)
      .foregroundStyle(color == nil ? Color.primary : .white)
      .background(color ?? .clear, in: RoundedRectangle(cornerRadius: 8))
      .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(color == nil ? Color.secondary.opacity(0.35) : .clear))
      .opacity(enabled ? (configuration.isPressed ? 0.75 : 1) : 0.45)
  }
}

struct WorkspaceInspector: View {
  @ObservedObject var review: WorkspaceReview
  @ObservedObject var workspace: Workspace
  @Environment(\.openWindow) var openWindow
  @FocusState private var editing: Bool
  let section: WorkspaceReview.Section
  @Environment(\.colorScheme) private var systemMode
  private var dark: Bool { (review.boardMode ?? systemMode) == .dark }
  private var ink: Color { Color(hex: dark ? 0xeeeff3 : 0x202429) }
  private var paper: Color { Color(hex: dark ? 0x1b1d22 : 0xffffff) }
  private var muted: Color { Color(hex: dark ? 0xacb1bd : 0x616973) }

  private func syncAppearance() async {
    let script = "[document.body.classList.contains('dark') ? 'dark' : 'light', getComputedStyle(document.body).getPropertyValue('--accent').trim()]"
    guard let values = try? await workspace.web.evaluateJavaScript(script) as? [String],
          values.count == 2, !Task.isCancelled else { return }
    review.boardMode = values[0] == "dark" ? .dark : .light
    if let rgb = Int(values[1].dropFirst(), radix: 16),
       [0x345ae0, 0x7140c8, 0xb32261, 0xad460e, 0x187143, 0x006e78].contains(rgb) {
      review.accent = Color(hex: rgb)
    }
  }

  var body: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 16) {
        content
      }
      .textFieldStyle(.roundedBorder)
      .font(.system(size: 14)).lineSpacing(3)
      .frame(maxWidth: .infinity, alignment: .leading)
      .padding(24)
    }
    .background(paper)
    .foregroundStyle(ink)
    .environment(\.colorScheme, dark ? .dark : .light)
    .tint(review.accent)
    .task { await syncAppearance() }
    .onAppear {
      review.visible = true
      editing = true
      CloudRehearsal.exercise(review)
    }
    .onDisappear { if review.section == nil { review.visible = false } }
    .onExitCommand { review.finish() }
  }

  private func heading(_ text: String) -> some View {
    Text(text).font(.system(size: 20, weight: .semibold)).accessibilityAddTraits(.isHeader)
  }

  private func actions(_ label: String, disabled: Bool = false, destructive: Bool = false,
                       cancel: String = "Cancel", perform: @escaping () -> Void) -> some View {
    HStack(spacing: 8) {
      Button(label, action: perform)
        .buttonStyle(ActionStyle(color: destructive ? Color(hex: 0xb13c39) : review.accent))
        .disabled(disabled)
      Button(cancel) { review.finish() }.buttonStyle(ActionStyle(color: nil))
    }
  }

  @ViewBuilder private var content: some View {
    switch section {
    case .key:
      heading("OpenAI API key")
      SecureField("API key", text: $review.secret).focused($editing)
        .accessibilityLabel("OpenAI API key").onSubmit { review.saveKey() }
      Toggle("Save in Keychain on this Mac", isOn: $review.remember).disabled(CloudRehearsal.live)
      Text(review.remember ? "VERITAS will use this key when you reopen the app." :
        "This key lasts until you quit. Saving it removes any previous key from Keychain.").foregroundStyle(muted)
      if let error = review.error { Text(error).foregroundStyle(.red) }
      actions("Save key") { review.saveKey() }
    case .send:
      heading("Review your message")
      Text("OpenAI will receive the text below. Your API account may be charged.")
      Text(verbatim: review.detail).textSelection(.enabled).font(.system(size: 13))
        .frame(maxWidth: .infinity, alignment: .leading).padding(12)
        .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 8))
      if review.allowFollow {
        Toggle("Allow follow-ups in this chat", isOn: $review.follow)
        Text("Review again if you close the chat or change the shared details or instructions.").foregroundStyle(muted)
      }
      actions("Send to OpenAI") { review.consent() }
    case .backup:
      heading("Back up your personal board")
      Text("Export a backup in Settings and check that you can restore it in a separate workspace before erasing this board.")
      actions("I checked my backup") { review.show(.erase) }
      Button("Continue without a backup") { review.show(.erase) }.buttonStyle(.link)
    case .erase:
      heading("Erase personal board")
      Text("This permanently deletes your personal projects, tasks, chats, drafts and settings on this Mac. Team workspaces and exported backups stay intact. You can’t undo this.")
      actions("Erase Personal Board", destructive: true) {
        review.finish()
        Task { await workspace.erasePersonalBoard() }
      }
    case .link:
      heading("Open task link")
      Text(workspace.address == Address.personal ? "Personal board" : workspace.address.absoluteString)
      TextField("veritas://task/…", text: $workspace.taskLink).focused($editing)
      if let error = workspace.linkError { Text(error).foregroundStyle(.red) }
      actions("Open") {
        guard let url = URL(string: workspace.taskLink), Address.taskFragment(url) != nil else {
          workspace.linkError = "Enter a valid VERITAS task link."
          return
        }
        Task {
          if await workspace.openTaskURL(url) { workspace.showingTaskLink = false }
          else { workspace.linkError = "Open your board and finish any pending edits first." }
        }
      }
    case .local:
      heading("Connect to local server")
      Text("Enter the port for the VERITAS server running on this Mac. Your personal board stays separate.")
      TextField("Port", text: $workspace.enteredPort).focused($editing)
      Text(Address.local(workspace.enteredPort)?.absoluteString ?? "Enter a port from 1 to 65535.")
      actions("Connect", disabled: Address.local(workspace.enteredPort) == nil) {
        guard Address.local(workspace.enteredPort) != nil else { return }
        review.finish()
        openWindow(id: "local", value: workspace.enteredPort)
      }
    case .team:
      heading("Connect to a team")
      Text("Connect to Tailscale and enter your team’s private VERITAS address.")
      TextField("board.example.ts.net", text: $workspace.enteredHost).focused($editing)
      if !workspace.enteredHost.isEmpty && Address.team(workspace.enteredHost) == nil {
        Text("Enter a Tailscale hostname without a path or port.")
      }
      actions("Connect", disabled: Address.team(workspace.enteredHost) == nil) {
        guard let url = Address.team(workspace.enteredHost) else { return }
        review.finish()
        openWindow(id: "team", value: url.absoluteString)
      }
    case .notice, .update, .draft:
      heading(review.title)
      Text(review.detail)
      if section == .notice {
        Button("Done") { review.finish() }.buttonStyle(ActionStyle(color: nil))
      } else if section == .draft {
        actions("Discard changes", destructive: true, cancel: "Stay") { review.finish(1) }
      } else {
        actions("View on GitHub", cancel: "Later") { review.finish(1) }
        Button("Skip This Release") { review.finish(2) }.buttonStyle(.link)
      }
    }
  }
}

struct WorkspaceLayout<Content: View>: View {
  let workspace: Workspace
  @ObservedObject var review: WorkspaceReview
  @ViewBuilder let content: () -> Content

  var body: some View {
    HStack(spacing: 0) {
      content().frame(maxWidth: .infinity, maxHeight: .infinity)
      if let section = review.section {
        Divider()
        WorkspaceInspector(review: review, workspace: workspace, section: section)
          .id(section).frame(width: 396)
      }
    }
    .onDisappear { review.finish() }
  }
}

private extension Color {
  init(hex: Int) {
    self.init(.sRGB, red: Double(hex >> 16) / 255,
      green: Double((hex >> 8) & 255) / 255, blue: Double(hex & 255) / 255)
  }
}
