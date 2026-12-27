import SwiftUI

struct MigrationNotice: View {
  let later: () -> Void
  let dismiss: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: DesignTokens.space6) {
      Text("Earlier Veritas Kanban installation found")
        .font(.system(size: DesignTokens.typeHeading, weight: .semibold))
        .accessibilityAddTraits(.isHeader)
      Text("Back up your workspace in 6.4. Then choose Projects → Migrate from 6.4 to preview your tasks. Keep the original for history, attachments and settings.")
        .fixedSize(horizontal: false, vertical: true)
      HStack(spacing: DesignTokens.space12) {
        Link("Review migration guide", destination: URL(
          string: "https://github.com/BradGroux/veritas-kanban/blob/main/docs/MIGRATION.md")!)
        Button("Don’t remind me", action: dismiss)
        Button("Later", action: later)
      }
    }
    .font(.system(size: DesignTokens.typeBody))
    .buttonStyle(WorkspaceButtonStyle(color: nil))
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, DesignTokens.space20)
    .padding(.vertical, DesignTokens.space12)
    .background(.background)
  }
}
