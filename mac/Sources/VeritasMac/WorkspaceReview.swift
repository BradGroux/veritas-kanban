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
  @Published var accent = DesignTokens.blue(false)

  private var pendingFileFailure = false

  func fileSaveFailed() {
    guard section == nil else {
      pendingFileFailure = true
      return
    }
    pendingFileFailure = false
    show(.notice, title: "File not saved",
         detail: "Try again with a new file name in a folder you can write to.")
  }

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
    // A review may open another step synchronously. Wait for that step to finish.
    if pendingFileFailure {
      Task { @MainActor [weak self] in
        guard let self, pendingFileFailure, section == nil else { return }
        fileSaveFailed()
      }
    }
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

struct WorkspaceButtonStyle: ButtonStyle {
  @Environment(\.colorScheme) private var mode
  private final class Hover: ObservableObject { @Published var active = false }
  @StateObject private var hover = Hover()
  let color: Color?
  @Environment(\.isEnabled) var enabled
  func makeBody(configuration: Configuration) -> some View {
    let dark = mode == .dark
    let highlight = hover.active && enabled
    configuration.label.font(.system(size: DesignTokens.typeBody, weight: .medium))
      .padding(.horizontal, DesignTokens.space12).frame(minHeight: DesignTokens.controlHeight)
      .foregroundStyle(color == nil ? DesignTokens.ink(dark) : .white)
      .background(color ?? (highlight ? DesignTokens.hover(dark) : .clear), in: RoundedRectangle(cornerRadius: DesignTokens.controlRadius))
      .contentShape(Rectangle())
      .brightness(highlight && color != nil ? DesignTokens.hoverBrightness - 1 : 0)
      .opacity(enabled ? (configuration.isPressed ? DesignTokens.pressedOpacity : 1) : DesignTokens.disabledOpacity)
      .onHover { hover.active = $0 }
  }
}

struct WorkspaceInspector: View {
  @ObservedObject var review: WorkspaceReview
  @ObservedObject var workspace: Workspace
  @Environment(\.openWindow) var openWindow
  @FocusState private var editing: Bool
  let section: WorkspaceReview.Section
  let headerHeight: CGFloat
  @Environment(\.colorScheme) private var systemMode
  private var dark: Bool { (review.boardMode ?? systemMode) == .dark }
  private var ink: Color { DesignTokens.ink(dark) }
  private var paper: Color { DesignTokens.paper(dark) }
  private var muted: Color { DesignTokens.sub(dark) }

  private func syncAppearance() async {
    let script = "[document.body.classList.contains('dark') ? 'dark' : 'light', getComputedStyle(document.body).getPropertyValue('--accent').trim()]"
    guard let values = try? await workspace.web.evaluateJavaScript(script) as? [String],
          values.count == 2, !Task.isCancelled else { return }
    review.boardMode = values[0] == "dark" ? .dark : .light
    if let rgb = Int(values[1].dropFirst(), radix: 16),
       DesignTokens.accents.contains(rgb) {
      review.accent = Color(hex: rgb)
    }
  }

  private var line: Color { DesignTokens.line(dark) }
  private var danger: Color { DesignTokens.danger(dark) }
  private var title: String {
    switch section {
    case .key: "OpenAI API key"
    case .send: "Review your message"
    case .backup: "Back up your personal board"
    case .erase: "Erase personal board"
    case .link: "Open task link"
    case .local: "Connect to local server"
    case .team: "Connect to a team"
    case .draft: "Unsaved draft"
    case .notice, .update: review.title
    }
  }

  // Mirror .chat-panel and .chat-head. Credentials and consent stay in native controls.
  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: DesignTokens.space4) {
        Text(title).font(.system(size: DesignTokens.typeHeading, weight: .semibold))
          .accessibilityAddTraits(.isHeader).padding(.leading, DesignTokens.space6)
        Spacer(minLength: 0)
        Button { review.finish() } label: {
          Image(systemName: "xmark").font(.system(size: DesignTokens.typeCaption, weight: .medium))
            .frame(width: DesignTokens.controlHeight, height: DesignTokens.controlHeight).contentShape(Rectangle())
        }
        .buttonStyle(.plain).foregroundStyle(muted)
        .keyboardShortcut(.cancelAction).accessibilityLabel("Close").help("Close")
      }
      .padding(.horizontal, DesignTokens.space18)
      .frame(minHeight: headerHeight)
      .overlay(alignment: .bottom) { Rectangle().fill(line).frame(height: 1) }
      ScrollView {
        VStack(alignment: .leading, spacing: DesignTokens.space16) {
          content
        }
        .font(.system(size: DesignTokens.typeBody)).lineSpacing(4)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(DesignTokens.space24)
      }
    }
    .background(paper, ignoresSafeAreaEdges: [])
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
  }

  private func field<Control: View>(_ title: String, @ViewBuilder control: () -> Control) -> some View {
    VStack(alignment: .leading, spacing: DesignTokens.space8) {
      Text(title)
      control()
        .textFieldStyle(.plain)
        .accessibilityLabel(title)
        .padding(.horizontal, DesignTokens.space10).frame(minHeight: 37)
        .overlay(RoundedRectangle(cornerRadius: DesignTokens.controlRadius).strokeBorder(line))
        .overlay {
          if editing {
            RoundedRectangle(cornerRadius: DesignTokens.controlRadius + 3).stroke(dark ? DesignTokens.blue(true) : review.accent, lineWidth: 2)
              .padding(-3)
          }
        }
    }
  }

  private func option(_ title: String, value: Binding<Bool>) -> some View {
    Toggle(isOn: value) { Text(title).font(.system(size: DesignTokens.typeBody)) }
      .toggleStyle(.checkbox).controlSize(.regular)
  }

  private func actions(_ label: String, disabled: Bool = false, destructive: Bool = false,
                       cancel: String = "Cancel", perform: @escaping () -> Void) -> some View {
    HStack(spacing: DesignTokens.space8) {
      Button(label, action: perform)
        .buttonStyle(WorkspaceButtonStyle(color: destructive ? DesignTokens.danger(false) : review.accent))
        .disabled(disabled)
      Button(cancel) { review.finish() }.buttonStyle(WorkspaceButtonStyle(color: nil))
    }
  }

  @ViewBuilder private var content: some View {
    switch section {
    case .key:
      field("API key") {
        SecureField("Enter your key", text: $review.secret).focused($editing).onSubmit { review.saveKey() }
      }
      option("Save in Keychain on this Mac", value: $review.remember).disabled(CloudRehearsal.live)
      Text(review.remember ? "VERITAS will use this key when you reopen the app." :
        "Closing Personal Board clears this key. Saving it removes any previous key from Keychain.").foregroundStyle(muted)
      if let error = review.error { Text(error).foregroundStyle(danger) }
      actions("Save key") { review.saveKey() }
    case .send:
      let usesCodex = review.title == "ChatGPT via Codex"
      let usesAntigravity = review.title == "Google Antigravity"
      Text(usesAntigravity ? "Antigravity will send this message and the details below to Google using your signed-in account." :
        usesCodex ? "Codex will send this message and the details below to OpenAI using your ChatGPT plan." :
        "OpenAI will receive this message and any included task details. API charges may apply.").foregroundStyle(muted)
      Text(verbatim: review.detail).textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading).padding(DesignTokens.space12)
        .background(DesignTokens.soft(dark), in: RoundedRectangle(cornerRadius: DesignTokens.controlRadius))
      if review.allowFollow {
        option("Allow follow-ups in this chat", value: $review.follow)
        Text("Review again if you close the chat or change the shared details or instructions.").foregroundStyle(muted)
      }
      actions(usesAntigravity ? "Send via Antigravity" : usesCodex ? "Send via Codex" : "Send to OpenAI") { review.consent() }
    case .backup:
      Text("Export a backup from Settings, then restore it in a separate workspace to check it before you erase this board.").foregroundStyle(muted)
      actions("I checked my backup") { review.show(.erase) }
      Button("Continue without a backup") { review.show(.erase) }.buttonStyle(.plain).foregroundStyle(danger).frame(minHeight: DesignTokens.controlHeight)
    case .erase:
      Text("This permanently deletes your personal projects, tasks, chats, drafts and settings on this Mac. Team workspaces and exported backups stay intact. You can’t undo this.")
      actions("Erase Personal Board", destructive: true) {
        review.finish()
        Task { await workspace.erasePersonalBoard() }
      }
    case .link:
      Text(workspace.address == Address.personal ? "Personal board" : workspace.address.absoluteString)
      field("Task link") { TextField("veritas://task/…", text: $workspace.taskLink).focused($editing) }
      if let error = workspace.linkError { Text(error).foregroundStyle(danger) }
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
      Text("Enter the port for the VERITAS server running on this Mac. Your personal board stays separate.")
      field("Port") { TextField("7030", text: $workspace.enteredPort).focused($editing) }
      if let address = Address.local(workspace.enteredPort) {
        Text(address.absoluteString).foregroundStyle(muted)
      } else {
        Text("Enter a port from 1 to 65535.").foregroundStyle(danger)
      }
      actions("Connect", disabled: Address.local(workspace.enteredPort) == nil) {
        guard Address.local(workspace.enteredPort) != nil else { return }
        review.finish()
        openWindow(id: "local", value: workspace.enteredPort)
      }
    case .team:
      Text("Connect to Tailscale and enter your team’s private VERITAS address.")
      field("Team address") { TextField("board.example.ts.net", text: $workspace.enteredHost).focused($editing) }
      if !workspace.enteredHost.isEmpty && Address.team(workspace.enteredHost) == nil {
        Text("Enter a Tailscale hostname without a path or port.").foregroundStyle(danger)
      }
      actions("Connect", disabled: Address.team(workspace.enteredHost) == nil) {
        guard let url = Address.team(workspace.enteredHost) else { return }
        review.finish()
        openWindow(id: "team", value: url.absoluteString)
      }
    case .notice, .update, .draft:
      Text(review.detail).foregroundStyle(muted)
      if section == .notice {
        Button("Done") { review.finish() }.buttonStyle(WorkspaceButtonStyle(color: review.accent))
      } else if section == .draft {
        actions("Discard changes", destructive: true, cancel: "Stay") { review.finish(1) }
      } else {
        actions("View on GitHub", cancel: "Later") { review.finish(1) }
        Button("Skip this release") { review.finish(2) }.buttonStyle(.link)
      }
    }
  }
}

struct WorkspaceLayout<Content: View>: View {
  let workspace: Workspace
  @ObservedObject var review: WorkspaceReview
  @ViewBuilder let content: () -> Content

  var body: some View {
    GeometryReader { bounds in
      HStack(spacing: 0) {
        content().frame(maxWidth: .infinity, maxHeight: .infinity)
        if let section = review.section {
          let width: CGFloat = 396
          let dark = review.boardMode == .dark
          Rectangle().fill(DesignTokens.line(dark)).frame(width: 1)
          WorkspaceInspector(review: review, workspace: workspace, section: section,
                             headerHeight: bounds.size.width - width - 1 <= DesignTokens.compactWidth
                               ? DesignTokens.compactHeaderHeight : DesignTokens.headerHeight)
            .id(section).frame(width: width)
        }
      }
    }
    .onDisappear { review.finish() }
  }
}

extension Color {
  init(hex: Int) {
    self.init(.sRGB, red: Double(hex >> 16) / 255,
      green: Double((hex >> 8) & 255) / 255, blue: Double(hex & 255) / 255)
  }
}
