import Foundation
import FoundationModels

guard SystemLanguageModel.default.isAvailable else { exit(2) }
let data = FileHandle.standardInput.readDataToEndOfFile()
guard let message = String(data: data, encoding: .utf8), !message.isEmpty else { exit(3) }
let session = LanguageModelSession(instructions: "Write a single sentence. Use the supplied facts only.")
let response = try await session.respond(to: message)
print(response.content)
