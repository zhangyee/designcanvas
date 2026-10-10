import XCTest
import AppKit
import PDFKit
@testable import DesignCanvasExporter

@MainActor final class ExporterTests: XCTestCase {
    func fixture() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: root.appendingPathComponent(".designcanvas"), withIntermediateDirectories: false)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        return root.resolvingSymlinksInPath()
    }
    func board(_ root: URL, width: Double = 80, height: Double = 60, html: String? = nil) throws -> ExportBoard {
        let id = UUID().uuidString
        try (html ?? "<html><head><style>html,body{margin:0;background:#ff0000}</style></head><body><script>document.body.style.background='blue'</script></body></html>").write(to: root.appendingPathComponent("\(id).dc.html"), atomically: true, encoding: .utf8)
        return ExportBoard(artboardId: id, artboardRevision: 2, projection: "\(id).dc.html", width: width, height: height)
    }
    func request(_ root: URL, boards: [ExportBoard], format: String = "png", scale: Int = 1) -> ExportRequest {
        ExportRequest(schemaVersion: 1, taskId: UUID().uuidString, taskRevision: 3, inputRoot: root.path, canonicalRoot: root.appendingPathComponent(".designcanvas").path, outputDirectory: root.path, format: format, scale: scale, timeoutMs: 5000, artboards: boards, assets: [:])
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
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(response)) as? [String: Any])
        XCTAssertEqual(json["rolledBack"] as? Bool, false)
        XCTAssertTrue(FileManager.default.fileExists(atPath: try XCTUnwrap(response.manifest)))
        let repeated = await Exporter().export(request(root, boards: [first]))
        XCTAssertFalse(try XCTUnwrap(repeated.results.first).ok)
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent("\(last.artboardId).png").path))
    }
    func testMovingOutputDuringRenderingReturnsBatchFailureWithoutStaleDestinations() async throws {
        let root = try fixture(), boards = try [board(root), board(root), board(root)]
        var input = request(root, boards: boards)
        let output = root.appendingPathComponent("output"), canonical = root.appendingPathComponent(".designcanvas")
        let moved = canonical.appendingPathComponent("moved-output")
        input.outputDirectory = output.path
        // Observe an actual completed first PNG; the next WKWebView render yields
        // the actor while this real filesystem operation moves the output.
        let mover = Task { @MainActor in
            for _ in 0..<5000 {
                if FileManager.default.fileExists(atPath: output.appendingPathComponent("\(boards[0].artboardId).png").path) {
                    try FileManager.default.moveItem(at: output, to: moved)
                    try FileManager.default.createSymbolicLink(atPath: output.path, withDestinationPath: canonical.path)
                    return true
                }
                try await Task.sleep(nanoseconds: 1_000_000)
            }
            return false
        }
        let response = await Exporter().export(input)
        let didMove = try await mover.value
        XCTAssertTrue(didMove)
        XCTAssertEqual(response.error?.code, "OUTPUT_DIRECTORY_MOVED")
        XCTAssertEqual(response.results.map(\.ok), [false, false, false])
        XCTAssertEqual(response.results.map(\.artboardId), boards.map(\.artboardId))
        XCTAssertTrue(response.results.allSatisfy { $0.destination.isEmpty && $0.error?.code == "OUTPUT_DIRECTORY_MOVED" && $0.taskRevision == 3 && $0.artboardRevision == 2 })
        XCTAssertNil(response.manifest)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: moved.path), [])
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: canonical.path), ["moved-output"])
    }
    func testPermissionChangeDuringRenderingRollsBackEverySuccessAndReportsTheOutcome() async throws {
        let root = try fixture(), boards = try [board(root), board(root), board(root)]
        var input = request(root, boards: boards)
        let output = root.appendingPathComponent("output")
        input.outputDirectory = output.path
        let changer = Task { @MainActor in
            for _ in 0..<5000 {
                if FileManager.default.fileExists(atPath: output.appendingPathComponent("\(boards[0].artboardId).png").path) {
                    try fileSystemCommand("/bin/chmod", ["0777", output.path])
                    return true
                }
                try await Task.sleep(nanoseconds: 1_000_000)
            }
            return false
        }
        let response = await Exporter().export(input)
        let didChange = try await changer.value
        XCTAssertTrue(didChange)
        XCTAssertEqual(response.error?.code, "UNSAFE_PATH")
        XCTAssertEqual(response.results.map(\.ok), [false, false, false])
        XCTAssertEqual(response.results.map(\.artboardId), boards.map(\.artboardId))
        XCTAssertTrue(response.results.allSatisfy { $0.destination.isEmpty && $0.error?.code == "UNSAFE_PATH" && $0.taskRevision == 3 && $0.artboardRevision == 2 })
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(response)) as? [String: Any])
        XCTAssertEqual(json["rolledBack"] as? Bool, true)
        XCTAssertNil(response.manifest)
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: output.path), [])
    }
    func testIncompletePermissionCleanupReturnsHonestJSONDestinations() async throws {
        let root = try fixture(), boards = try [board(root), board(root), board(root)]
        var input = request(root, boards: boards)
        let output = root.appendingPathComponent("output")
        input.outputDirectory = output.path
        let changer = Task { @MainActor in
            for _ in 0..<5000 {
                if FileManager.default.fileExists(atPath: output.appendingPathComponent("\(boards[0].artboardId).png").path) {
                    try fileSystemCommand("/bin/chmod", ["0000", output.path])
                    return true
                }
                try await Task.sleep(nanoseconds: 1_000_000)
            }
            return false
        }
        defer { try? fileSystemCommand("/bin/chmod", ["0700", output.path]) }
        let response = await Exporter().export(input)
        let didChange = try await changer.value
        XCTAssertTrue(didChange)
        XCTAssertEqual(response.error?.code, "ROLLBACK_FAILED")
        XCTAssertFalse(response.rolledBack)
        XCTAssertEqual(response.results.map(\.ok), [false, false, false])
        let affected = try XCTUnwrap(response.affectedDestinations)
        XCTAssertEqual(affected.count, 1)
        XCTAssertEqual(response.results[0].destination, affected[0])
        XCTAssertTrue(response.results.dropFirst().allSatisfy { $0.destination.isEmpty })
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(response)) as? [String: Any])
        XCTAssertEqual(json["rolledBack"] as? Bool, false)
        XCTAssertEqual(json["affectedDestinations"] as? [String], affected)
        try fileSystemCommand("/bin/chmod", ["0700", output.path])
        XCTAssertTrue(FileManager.default.fileExists(atPath: affected[0]))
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
    func testUnrepresentablePixelsAreIsolatedAndJSONEncodable() async throws {
        let root = try fixture(), first = try board(root), broken = try board(root, width: 1e308), last = try board(root)
        let response = await Exporter().export(request(root, boards: [first, broken, last], scale: 3))
        XCTAssertNil(response.error)
        XCTAssertEqual(response.results.map(\.ok), [true, false, true])
        let bad = try XCTUnwrap(response.results.first(where: { $0.artboardId == broken.artboardId }))
        XCTAssertEqual(bad.error?.code, "INVALID_DIMENSIONS")
        XCTAssertEqual(bad.taskRevision, 3)
        XCTAssertEqual(bad.artboardRevision, 2)
        let encoded = try JSONEncoder().encode(response)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        let results = try XCTUnwrap(json["results"] as? [[String: Any]])
        XCTAssertNil(results[1]["pixelSize"])
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent("\(last.artboardId).png").path))
    }
    func testLongHorizontalAndVerticalArtboardsAtThreeTimesAndPDFLogicalPages() async throws {
        let root = try fixture()
        var boards: [ExportBoard] = []
        for (width, height) in [(12000.0, 100.0), (100.0, 12000.0)] {
            let html = "<style>html,body{margin:0;width:\(width)px;height:\(height)px;background:#f00}div{position:absolute;left:\(width-30)px;top:\(height-30)px;width:30px;height:30px;background:#00ff00}</style><div></div>"
            let item = try board(root, width: width, height: height, html: html)
            boards.append(item)
            let response = await Exporter().export(request(root, boards: [item], scale: 3))
            XCTAssertTrue(try XCTUnwrap(response.results.first).ok, "\(response)")
            let pixels = try XCTUnwrap(NSBitmapImageRep(data: Data(contentsOf: root.appendingPathComponent("\(item.artboardId).png"))))
            XCTAssertEqual(pixels.pixelsWide, Int(width * 3))
            XCTAssertEqual(pixels.pixelsHigh, Int(height * 3))
            for (x, y) in [(10, 10), (pixels.pixelsWide / 2, pixels.pixelsHigh / 2)] {
                let color = try XCTUnwrap(pixels.colorAt(x: x, y: y)?.usingColorSpace(.deviceRGB))
                XCTAssertGreaterThan(color.redComponent, 0.9)
                // Large snapshots may carry the display profile; distinguish the red
                // content from a blank, clipped, or misplaced green region.
                XCTAssertGreaterThan(color.redComponent - color.greenComponent, 0.7)
            }
            let end = try XCTUnwrap(pixels.colorAt(x: pixels.pixelsWide - 10, y: pixels.pixelsHigh - 10)?.usingColorSpace(.deviceRGB))
            XCTAssertGreaterThan(end.greenComponent, 0.9)
            XCTAssertLessThan(end.redComponent, 0.1)
        }
        let response = await Exporter().export(request(root, boards: boards, format: "pdf"))
        XCTAssertEqual(response.results.map(\.ok), [true, true])
        let pdf = try XCTUnwrap(PDFDocument(url: root.appendingPathComponent("export.pdf")))
        XCTAssertEqual(pdf.pageCount, 2)
        XCTAssertEqual(pdf.page(at: 0)?.bounds(for: .mediaBox).size, CGSize(width: 12000, height: 100))
        XCTAssertEqual(pdf.page(at: 1)?.bounds(for: .mediaBox).size, CGSize(width: 100, height: 12000))
    }
}
