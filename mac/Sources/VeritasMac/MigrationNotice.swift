import SwiftUI

struct MigrationNotice: View {
  let later: () -> Void
  let dismiss: () -> Void

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      Text("Earlier Veritas Kanban installation found")
        .font(.headline)
        .accessibilityAddTraits(.isHeader)
      Text("Back up your workspace in 6.4. Then choose Projects → Migrate from 6.4 to preview your tasks. Keep the original for history, attachments and settings.")
        .fixedSize(horizontal: false, vertical: true)
      HStack(spacing: 12) {
        Link("Review migration guide", destination: URL(
          string: "https://github.com/BradGroux/veritas-kanban/blob/main/docs/MIGRATION.md")!)
        Button("Don’t remind me", action: dismiss)
        Button("Later", action: later)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 20)
    .padding(.vertical, 12)
    .background(.background)
  }
}
