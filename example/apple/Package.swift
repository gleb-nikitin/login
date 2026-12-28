// swift-tools-version: 6.0
// Builds the sample app against the kit beside it, so that the workflow on a Mac compiles `App.swift` too.
import PackageDescription

let package = Package(
    name: "Example",
    platforms: [.iOS(.v17), .macOS(.v14)],
    dependencies: [.package(path: "../../swift")],
    targets: [
        .executableTarget(name: "Example", dependencies: [.product(name: "LoginKit", package: "swift"), .product(name: "LoginUI", package: "swift")],
                          path: ".", exclude: ["README.md", "test.ts"], sources: ["App.swift"]),
    ]
)
