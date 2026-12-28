// swift-tools-version: 6.0
// The package of the Swift kit: LoginKit is the calls and the form's logic, LoginUI the screens for iPhone and Mac.
import PackageDescription

let package = Package(
    name: "Login",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "LoginKit", targets: ["LoginKit"]),
        .library(name: "LoginUI", targets: ["LoginUI"]),
    ],
    targets: [
        .target(name: "LoginKit"),
        .target(name: "LoginUI", dependencies: ["LoginKit"], resources: [.process("Logos.xcassets")]),
        .testTarget(name: "LoginKitTests", dependencies: ["LoginKit"], exclude: ["cases.json"]),
    ]
)
