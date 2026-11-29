// swift-tools-version: 6.2
// SYNTHESIS Ω Apple Companion — NOT YET COMPILED OR TESTED (no macOS/Xcode in the dev environment).
import PackageDescription

let package = Package(
    name: "SynthesisCompanion",
    platforms: [.iOS(.v26), .macOS(.v26)],
    products: [
        .library(name: "SynthesisCompanionKit", targets: ["SynthesisCompanionKit"]),
    ],
    targets: [
        .target(name: "SynthesisCompanionKit"),
        .testTarget(name: "SynthesisCompanionKitTests", dependencies: ["SynthesisCompanionKit"]),
    ]
)
