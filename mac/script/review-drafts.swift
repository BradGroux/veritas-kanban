import Foundation
import FoundationModels

guard SystemLanguageModel.default.isAvailable else { exit(2) }
let requests = [
    "Write a one sentence product release note announcing offline task creation.",
    "Write one sentence announcing offline task creation and that syncing requires reconnection."
]
var drafts = [String]()
for request in requests {
    let session = LanguageModelSession(
        instructions: "Return only a concise, plain-text release note for a fictional project."
    )
    drafts.append(try await session.respond(to: request).content)
}
FileHandle.standardOutput.write(try JSONEncoder().encode(drafts))
