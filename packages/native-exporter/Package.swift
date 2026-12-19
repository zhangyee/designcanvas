// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "DesignCanvasCapture",
    platforms: [.macOS(.v14)],
    products: [.executable(name: "designcanvas-webkit-capture", targets: ["DesignCanvasCapture"])],
    targets: [
        .executableTarget(name: "DesignCanvasCapture"),
        .testTarget(name: "DesignCanvasCaptureTests", dependencies: ["DesignCanvasCapture"]),
    ]
)
