import XCTest
import WebKit
@testable import DesignCanvasExporter

@MainActor final class ResourceHandlerTests: XCTestCase {
    func testAuthorizedFileDeliveryUsesBoundedChunksAndExactLength() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: root) }
        let file = root.appendingPathComponent("asset")
        try Data(repeating: 42, count: 8 * 1024 * 1024 + 17).write(to: file)
        let task = ResourceTask(URL(string: "dc-export://bundle/assets/authorized")!)
        ResourceHandler(["/assets/authorized": .file(file, "image/png")]).webView(WKWebView(), start: task)
        XCTAssertNil(task.failure)
        XCTAssertTrue(task.finished)
        XCTAssertEqual(task.total, 8 * 1024 * 1024 + 17)
        XCTAssertEqual(task.expected, task.total)
        XCTAssertLessThanOrEqual(task.maximumChunk, 1024 * 1024)
    }
}

private final class ResourceTask: NSObject, WKURLSchemeTask {
    let request: URLRequest
    var total = 0, maximumChunk = 0, expected = 0
    var finished = false
    var failure: Error?
    init(_ url: URL) { request = URLRequest(url: url) }
    func didReceive(_ response: URLResponse) { expected = Int(response.expectedContentLength) }
    func didReceive(_ data: Data) { total += data.count; maximumChunk = max(maximumChunk, data.count) }
    func didFinish() { finished = true }
    func didFailWithError(_ error: Error) { failure = error }
}
