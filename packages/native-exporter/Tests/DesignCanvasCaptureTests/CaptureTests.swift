import AppKit
import Foundation
import Network
import XCTest
@testable import DesignCanvasCapture

final class CaptureTests: XCTestCase {
    @MainActor func testCapturesExactPixelsAtAllSupportedScales() async throws {
        let server = try await LocalPages.start()
        defer { server.stop() }
        let renderer = CaptureRenderer()
        for (width, height, scale) in [(43, 31, 1.0), (43, 31, 2), (43, 31, 3), (44, 32, 0.5), (44, 32, 0.25)] {
            let request = CaptureRequest(url: server.pageURL, width: width, height: height, scale: scale, captions: nil)
            let result: CapturedPage
            do { result = try await renderer.capture(request) }
            catch { return XCTFail("WebKit capture failed at \(scale)x: \(error)") }
            let image = try XCTUnwrap(NSBitmapImageRep(data: result.png))
            XCTAssertEqual(image.pixelsWide, Int(Double(width) * scale))
            XCTAssertEqual(image.pixelsHigh, Int(Double(height) * scale))
            let left = try XCTUnwrap(image.colorAt(x: 0, y: 0)?.usingColorSpace(.sRGB))
            let right = try XCTUnwrap(image.colorAt(x: image.pixelsWide - 1, y: image.pixelsHigh - 1)?.usingColorSpace(.sRGB))
            XCTAssertEqual(left.redComponent, 0, accuracy: 0.03)
            XCTAssertEqual(right.redComponent, 1, accuracy: 0.03)
            XCTAssertEqual(left.alphaComponent, 1)
            XCTAssertEqual(right.alphaComponent, 1)
        }
    }

    @MainActor func testReturnsMetricsForTheCapturedCaptionDocument() async throws {
        let server = try await LocalPages.start(extraMarkup: "<script>document.querySelector('section').dataset.caption = '99'</script>")
        defer { server.stop() }
        let request = CaptureRequest(url: server.pageURL, width: 80, height: 60, scale: 1, captions: true)
        let result = try await CaptureRenderer().capture(request)
        XCTAssertEqual(result.metrics, [CaptionBounds(index: 0, x: 0, y: 0, width: 21, height: 17)])
    }

    @MainActor func testRejectsMissingImages() async throws {
        let server = try await LocalPages.start(extraMarkup: #"<img src="assets/missing">"#)
        defer { server.stop() }
        let request = CaptureRequest(url: server.pageURL, width: 80, height: 60, scale: 1, captions: nil)
        do {
            _ = try await CaptureRenderer().capture(request)
            XCTFail("Captured a page after its image failed to load")
        } catch let error as CaptureFailure {
            XCTAssertEqual(error, .renderFailed)
        }
    }

    @MainActor func testRejectsFailedHttpResponseAndAllowsTheNextCapture() async throws {
        let server = try await LocalPages.start()
        defer { server.stop() }
        let renderer = CaptureRenderer()
        let request = CaptureRequest(url: server.pageURL, width: 40, height: 32, scale: 1, captions: nil)
        let missing = CaptureRequest(url: server.pageURL.replacingOccurrences(of: "00000000-", with: "10000000-"), width: 40, height: 32, scale: 1, captions: nil)
        do {
            _ = try await renderer.capture(missing)
            XCTFail("Captured an HTTP 404 response")
        } catch let error as CaptureFailure {
            XCTAssertEqual(error, .renderFailed)
        }
        let result = try await renderer.capture(request)
        XCTAssertFalse(result.png.isEmpty)
    }

    @MainActor func testRejectsRemoteAndNonStagingUrls() async {
        let renderer = CaptureRenderer()
        for url in ["https://example.invalid", "file:///etc/hosts", "http://127.0.0.1:1/index.html"] {
            do {
                _ = try await renderer.capture(CaptureRequest(url: url, width: 40, height: 32, scale: 1, captions: nil))
                XCTFail("Captured a non-staging URL")
            } catch let error as CaptureFailure {
                XCTAssertEqual(error, .invalidRequest)
            } catch {
                XCTFail("Unexpected capture error")
            }
        }
    }
}

private final class LocalPages {
    private static let path = "/e/" + String(repeating: "a", count: 43) + "/00000000-0000-4000-8000-000000000000.dc.html"
    private let listener: NWListener
    var pageURL: String { "http://127.0.0.1:\(listener.port!.rawValue)" + Self.path }

    init(listener: NWListener) {
        self.listener = listener
    }

    static func start(extraMarkup: String = "") async throws -> LocalPages {
        let config = NWParameters.tcp
        config.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        let queue = DispatchQueue(label: "DesignCanvasCaptureTests.http")
        let listener = try NWListener(using: config)
        listener.newConnectionHandler = { connection in
            connection.start(queue: queue)
            connection.receive(minimumIncompleteLength: 1, maximumLength: 16_384) { data, _, _, _ in
                guard let data, let request = String(data: data, encoding: .utf8) else {
                    connection.cancel()
                    return
                }
                let exists = request.hasPrefix("GET \(path) HTTP/")
                let body = exists ? """
                    <!doctype html><style>html,body{margin:0;overflow:hidden;background:#fff}
                    section{position:absolute;inset:0 auto 0 0;width:21px;height:17px;background:#000}</style>
                    <section data-caption="0"></section>
                    \(extraMarkup)
                    """ : "Missing"
                let status = exists ? "200 OK" : "404 Not Found"
                let response = "HTTP/1.1 \(status)\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: \(body.utf8.count)\r\nConnection: close\r\n\r\n\(body)"
                connection.send(content: Data(response.utf8), completion: .contentProcessed { _ in connection.cancel() })
            }
        }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            listener.stateUpdateHandler = { state in
                switch state {
                case .ready:
                    listener.stateUpdateHandler = nil
                    continuation.resume()
                case .failed(let error):
                    listener.stateUpdateHandler = nil
                    continuation.resume(throwing: error)
                default:
                    break
                }
            }
            listener.start(queue: queue)
        }
        return LocalPages(listener: listener)
    }

    func stop() { listener.cancel() }
}
