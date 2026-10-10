// swift-tools-version: 6.0
import PackageDescription
let package = Package(name: "DesignCanvasExporter", platforms: [.macOS(.v14)], products: [.executable(name: "designcanvas-exporter", targets: ["DesignCanvasExporter"])], targets: [.executableTarget(name: "DesignCanvasExporter"), .testTarget(name: "DesignCanvasExporterTests", dependencies: ["DesignCanvasExporter"])], swiftLanguageModes: [.v5])
