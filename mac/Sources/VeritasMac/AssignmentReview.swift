import SwiftUI

/// Keep approval in the originating window and outside the web page's control.
struct AssignmentReview: View {
  @ObservedObject var coding: CodingTask

  var body: some View {
    if let review = coding.review {
      VStack(alignment: .leading, spacing: 10) {
        HStack {
          Text("Run with " + review.agent).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
          Spacer()
          Button("Cancel") { coding.resolve(review, approved: false) }
            .keyboardShortcut(.cancelAction)
          Button("Assign and run") { coding.resolve(review, approved: true) }
            .buttonStyle(.borderedProminent)
        }
        ScrollView {
          VStack(alignment: .leading, spacing: 6) {
            Text(verbatim: review.task).textSelection(.enabled)
            Grid(alignment: .leading, horizontalSpacing: 14, verticalSpacing: 4) {
              GridRow {
                Text("Repository").foregroundStyle(.secondary)
                Text(verbatim: review.repository)
              }
              GridRow {
                Text("Commit").foregroundStyle(.secondary)
                Text(verbatim: review.revision).monospaced()
              }
              GridRow {
                Text("Test").foregroundStyle(.secondary)
                Text(verbatim: review.command).monospaced()
              }
            }.font(.callout).textSelection(.enabled)
          }.frame(maxWidth: .infinity, alignment: .leading)
        }
        .frame(maxHeight: 132)
        .fixedSize(horizontal: false, vertical: true)
        .scrollBounceBehavior(.basedOnSize)
        Text("This sends the task and a copy of the code to the agent. The agent and tests run outside the sandbox with your Mac permissions. Your provider may charge for this run.")
          .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
      }
      .padding(.horizontal, 20).padding(.vertical, 14)
      .background(review.dark ? Color(white: 0.13) : Color(white: 0.965))
      .environment(\.colorScheme, review.dark ? .dark : .light)
      .controlSize(.large)
      .id(review.id)
    }
  }
}
