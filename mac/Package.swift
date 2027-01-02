// swift-tools-version: 6.0
import PackageDescription

let package = Package(
  name: "VeritasMac",
  platforms: [.macOS(.v14)],
  targets: [
    .systemLibrary(name: "CVeritasCore"),
    .executableTarget(name: "VeritasMac", dependencies: ["CVeritasCore"]),
  ]
)
