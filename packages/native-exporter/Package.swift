// swift-tools-version: 6.0
import PackageDescription
let package = Package(name: "DesignCanvasExporter", platforms: [.macOS(.v14)], products: [.executable(name: "designcanvas-exporter", targets: ["DesignCanvasExporter"])], targets: [.systemLibrary(name: "CMembership"), .executableTarget(name: "DesignCanvasExporter", dependencies: ["CMembership"]), .testTarget(name: "DesignCanvasExporterTests", dependencies: ["DesignCanvasExporter"])], swiftLanguageModes: [.v5])
