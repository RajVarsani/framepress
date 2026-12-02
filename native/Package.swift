// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "FramepressCapture",
    platforms: [.macOS(.v14)],
    products: [.executable(name: "framepress-capture", targets: ["FramepressCapture"])],
    targets: [.executableTarget(name: "FramepressCapture")]
)
