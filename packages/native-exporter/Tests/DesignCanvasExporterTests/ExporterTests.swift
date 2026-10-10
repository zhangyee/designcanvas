import XCTest
import AppKit
import PDFKit
@testable import DesignCanvasExporter

@MainActor final class ExporterTests: XCTestCase {
    func fixture() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        return root.resolvingSymlinksInPath()
    }
    func board(_ root: URL, width: Double = 80, height: Double = 60, html: String? = nil) throws -> ExportBoard {
        let id = UUID().uuidString
        try (html ?? "<html><head><style>html,body{margin:0;background:#ff0000}</style></head><body><script>document.body.style.background='blue'</script></body></html>").write(to: root.appendingPathComponent("\(id).dc.html"), atomically: true, encoding: .utf8)
        return ExportBoard(artboardId: id, artboardRevision: 2, projection: "\(id).dc.html", width: width, height: height)
    }
    func request(_ root: URL, boards: [ExportBoard], format: String = "png", scale: Int = 1) -> ExportRequest {
        ExportRequest(schemaVersion: 1, taskId: UUID().uuidString, taskRevision: 3, inputRoot: root.path, outputDirectory: root.path, format: format, scale: scale, timeoutMs: 5000, artboards: boards, assets: [:])
    }
    func testSnapshotExactScalesAndBusinessScriptDisabled() async throws {
        for scale in [1, 2, 3] {
            let root = try fixture(), item = try board(root)
            let response = await Exporter().export(request(root, boards: [item], scale: scale))
            XCTAssertNil(response.error)
            XCTAssertTrue(try XCTUnwrap(response.results.first).ok, "\(response)")
            let bitmap = try XCTUnwrap(NSBitmapImageRep(data: Data(contentsOf: root.appendingPathComponent("\(item.artboardId).png"))))
            XCTAssertEqual(bitmap.pixelsWide, 80 * scale)
            XCTAssertEqual(bitmap.pixelsHigh, 60 * scale)
            let color = try XCTUnwrap(bitmap.colorAt(x: 10, y: 10)?.usingColorSpace(.deviceRGB))
            XCTAssertGreaterThan(color.redComponent, 0.9)
            XCTAssertLessThan(color.blueComponent, 0.1)
        }
    }
    func testKeepsSuccessesAroundMissingImageAndDestinationConflict() async throws {
        let root = try fixture(), first = try board(root), broken = try board(root, html: "<img src='/assets/missing'>"), last = try board(root)
        let response = await Exporter().export(request(root, boards: [first, broken, last]))
        XCTAssertNil(response.error)
        XCTAssertEqual(response.results.map(\.ok), [true, false, true])
        let repeated = await Exporter().export(request(root, boards: [first]))
        XCTAssertFalse(try XCTUnwrap(repeated.results.first).ok)
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent("\(last.artboardId).png").path))
    }
    func testPDFMixedLogicalPages() async throws {
        let root = try fixture()
        let response = await Exporter().export(request(root, boards: [try board(root), try board(root, width: 39, height: 84)], format: "pdf"))
        XCTAssertEqual(response.results.map(\.ok), [true, true])
        let pdf = try XCTUnwrap(PDFDocument(url: root.appendingPathComponent("export.pdf")))
        XCTAssertEqual(pdf.pageCount, 2)
        XCTAssertEqual(pdf.page(at: 0)?.bounds(for: .mediaBox).size, CGSize(width: 80, height: 60))
        XCTAssertEqual(pdf.page(at: 1)?.bounds(for: .mediaBox).size, CGSize(width: 39, height: 84))
        XCTAssertEqual(response.results[1].pixelSize, ExportSize(width: 78, height: 168))
        let thumbnail = try XCTUnwrap(pdf.page(at: 0)?.thumbnail(of: CGSize(width: 80, height: 60), for: .mediaBox))
        let pixels = try XCTUnwrap(NSBitmapImageRep(data: thumbnail.tiffRepresentation!))
        let color = try XCTUnwrap(pixels.colorAt(x: 40, y: 30)?.usingColorSpace(.deviceRGB))
        XCTAssertGreaterThan(color.redComponent, 0.9)
        // PDFKit thumbnails apply the display color profile; assert the red raster,
        // distinguishing it from a blank white page or executed blue page script.
        XCTAssertGreaterThan(color.redComponent - color.blueComponent, 0.7)
    }
    func testWaitsForAuthorizedLocalImageDecode() async throws {
        let root = try fixture(), sha = String(repeating: "a", count: 64)
        let source = try XCTUnwrap(NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 4, pixelsHigh: 4, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0))
        for x in 0..<4 { for y in 0..<4 { source.setColor(NSColor(deviceRed: 0, green: 1, blue: 0, alpha: 1), atX: x, y: y) } }
        try source.representation(using: .png, properties: [:])!.write(to: root.appendingPathComponent(sha))
        let item = try board(root, html: "<style>body{margin:0}</style><img src='/assets/\(sha)' width='80' height='60'>")
        var input = request(root, boards: [item])
        input.assets[sha] = ExportAsset(file: sha, mimeType: "image/png")
        let result = await Exporter().export(input)
        XCTAssertEqual(result.results.map(\.ok), [true])
        let pixels = try XCTUnwrap(NSBitmapImageRep(data: Data(contentsOf: root.appendingPathComponent("\(item.artboardId).png"))))
        let color = try XCTUnwrap(pixels.colorAt(x: 40, y: 30)?.usingColorSpace(.deviceRGB))
        XCTAssertGreaterThan(color.greenComponent, 0.9)
        XCTAssertLessThan(color.redComponent, 0.1)
    }
    func testRejectsScaleTraversalAndSymlink() async throws {
        let root = try fixture(), item = try board(root)
        var input = request(root, boards: [item], scale: 4)
        let invalid = await Exporter().export(input)
        XCTAssertNotNil(invalid.error)
        input.scale = 1
        input.artboards[0].projection = "../outside.html"
        let traversal = await Exporter().export(input)
        XCTAssertFalse(try XCTUnwrap(traversal.results.first).ok)
        input.artboards[0].projection = item.projection
        try FileManager.default.removeItem(at: root.appendingPathComponent(item.projection))
        try FileManager.default.createSymbolicLink(atPath: root.appendingPathComponent(item.projection).path, withDestinationPath: "/etc/hosts")
        let symlink = await Exporter().export(input)
        XCTAssertFalse(try XCTUnwrap(symlink.results.first).ok)
    }
}
