import AppKit
import Foundation
import ImageIO
import UniformTypeIdentifiers
import WebKit

enum CaptureFailure: String, Error {
    case invalidRequest = "INVALID_INPUT"
    case invalidDimensions = "INVALID_DIMENSIONS"
    case tooLarge = "EXPORT_TOO_LARGE"
    case timeout = "EXPORT_TIMEOUT"
    case dimensionMismatch = "CAPTURE_DIMENSIONS_MISMATCH"
    case captionMetrics = "INVALID_CAPTION_METRICS"
    case renderFailed = "EXPORT_FAILED"
}

struct CaptureRequest: Decodable, Sendable {
    let url: String
    let width: Int
    let height: Int
    let scale: Double
    let captions: Bool?

    func stagingURL() throws -> URL {
        guard let url = URL(string: url), url.scheme == "http", url.host == "127.0.0.1",
              let port = url.port, (1...65_535).contains(port),
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil
        else { throw CaptureFailure.invalidRequest }
        let path = url.path
        let validationPath = #"^/e/[A-Za-z0-9_-]{43}/(?:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.dc\.html|_capture/[1-9][0-9]*/[1-9][0-9]*/(?:1|2|3|0\.5|0\.25)\.html)$"#
        guard path.range(of: validationPath, options: .regularExpression) != nil,
              self.url == "http://127.0.0.1:\(port)\(path)" else { throw CaptureFailure.invalidRequest }
        return url
    }

    func pixelSize() throws -> (width: Int, height: Int) {
        let maximumExactInteger = 9_007_199_254_740_991
        let pixelWidth = Double(width) * scale
        let pixelHeight = Double(height) * scale
        guard [1, 2, 3, 0.5, 0.25].contains(scale), (1...maximumExactInteger).contains(width),
              (1...maximumExactInteger).contains(height),
              pixelWidth >= 1, pixelWidth.rounded(.towardZero) == pixelWidth,
              pixelHeight >= 1, pixelHeight.rounded(.towardZero) == pixelHeight else {
            throw CaptureFailure.invalidDimensions
        }
        guard pixelWidth * pixelHeight <= 64_000_000 else { throw CaptureFailure.tooLarge }
        return (Int(pixelWidth), Int(pixelHeight))
    }
}

struct CaptionBounds: Codable, Equatable, Sendable {
    let index: Int
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

struct CapturedPage: Sendable {
    let png: Data
    let metrics: [CaptionBounds]?
}

@MainActor final class CaptureRenderer {
    private var localResources: WKContentRuleList?

    func capture(_ request: CaptureRequest) async throws -> CapturedPage {
        let destination = try request.stagingURL()
        let pixels = try request.pixelSize()
        if localResources == nil {
            // The staging server restricts document resources to its exact origin.
            // This supplementary rule allows only staging URLs and inline images.
            let rules = #"""
                [{"trigger":{"url-filter":".*"},"action":{"type":"block"}},
                 {"trigger":{"url-filter":"^http://127[.]0[.]0[.]1:[1-9][0-9]*/e/[A-Za-z0-9_-]+/"},"action":{"type":"ignore-previous-rules"}},
                 {"trigger":{"url-filter":"^data:"},"action":{"type":"ignore-previous-rules"}}]
                """#
            do {
                localResources = try await WKContentRuleListStore.default().compileContentRuleList(
                    forIdentifier: "DesignCanvasCaptureLocalResources", encodedContentRuleList: rules
                )
            } catch {
                throw CaptureFailure.renderFailed
            }
        }
        guard let localResources else { throw CaptureFailure.renderFailed }
        return try await PageCapture(request: request, destination: destination, pixels: pixels).run(localResources)
    }
}

@MainActor private final class PageCapture: NSObject, WKNavigationDelegate {
    private let request: CaptureRequest
    private let destination: URL
    private let pixels: (width: Int, height: Int)
    private var view: WKWebView?
    private var pending: CheckedContinuation<CapturedPage, Error>?
    private var timer: Task<Void, Never>?

    init(request: CaptureRequest, destination: URL, pixels: (width: Int, height: Int)) {
        self.request = request
        self.destination = destination
        self.pixels = pixels
    }

    func run(_ localResources: WKContentRuleList) async throws -> CapturedPage {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.userContentController.add(localResources)
        let view = WKWebView(
            frame: CGRect(x: 0, y: 0, width: request.width, height: request.height),
            configuration: configuration
        )
        self.view = view
        view.navigationDelegate = self
        return try await withCheckedThrowingContinuation { continuation in
            pending = continuation
            timer = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(15)) } catch { return }
                self?.finish(.failure(CaptureFailure.timeout))
            }
            view.load(URLRequest(url: destination, cachePolicy: .reloadIgnoringLocalCacheData))
        }
    }

    private func finish(_ result: Result<CapturedPage, Error>) {
        guard let continuation = pending else { return }
        pending = nil
        timer?.cancel()
        timer = nil
        view?.navigationDelegate = nil
        view?.stopLoading()
        view = nil
        continuation.resume(with: result)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.targetFrame?.isMainFrame == true && action.request.url == destination ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigation: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        guard navigation.isForMainFrame, let response = navigation.response as? HTTPURLResponse,
              response.url == destination, response.statusCode == 200, response.mimeType == "text/html" else {
            decisionHandler(.cancel)
            finish(.failure(CaptureFailure.renderFailed))
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        finish(.failure(CaptureFailure.renderFailed))
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        finish(.failure(CaptureFailure.renderFailed))
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        finish(.failure(CaptureFailure.renderFailed))
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        // Read static, app-owned code in an isolated world. Input cannot supply scripts.
        let readiness = """
            await document.fonts.ready;
            await Promise.all(Array.from(document.images, image => image.decode()));
            if (document.readyState !== 'complete' || Array.from(document.fonts).some(font => font.status === 'error')) return null;
            return JSON.stringify({
                width: window.innerWidth, height: window.innerHeight, deviceScale: window.devicePixelRatio,
                metrics: captions ? Array.from(document.querySelectorAll('section[data-caption]')).slice(0, 61).map(element => {
                    const rect = element.getBoundingClientRect();
                    return { index: Number(element.getAttribute('data-caption')), x: rect.x, y: rect.y, width: rect.width, height: rect.height };
                }) : null
            });
            """
        view.callAsyncJavaScript(
            readiness, arguments: ["captions": request.captions == true], in: nil, in: .defaultClient
        ) { [weak self] result in
            guard let self, self.pending != nil else { return }
            guard view.url == self.destination, case .success(let value) = result, let payload = value as? String else {
                self.finish(.failure(CaptureFailure.renderFailed))
                return
            }
            guard let settled = try? JSONDecoder().decode(SettledPage.self, from: Data(payload.utf8)) else {
                self.finish(.failure(CaptureFailure.captionMetrics))
                return
            }
            guard settled.width == self.request.width, settled.height == self.request.height,
                  settled.deviceScale.isFinite, settled.deviceScale > 0 else {
                self.finish(.failure(CaptureFailure.dimensionMismatch))
                return
            }
            self.snapshot(view, settled: settled)
        }
    }

    private struct SettledPage: Decodable {
        let width: Int
        let height: Int
        let deviceScale: Double
        let metrics: [CaptionBounds]?
    }

    private func snapshot(_ view: WKWebView, settled: SettledPage) {
        let configuration = WKSnapshotConfiguration()
        configuration.rect = view.bounds
        let widthInPoints = Double(pixels.width) / settled.deviceScale
        let heightInPoints = Double(pixels.height) / settled.deviceScale
        // WebKit truncates snapshot dimensions in points before multiplying by its
        // backing scale. Capture odd pixel geometry at an integral higher density.
        let integralPoints = widthInPoints == widthInPoints.rounded(.down) && heightInPoints == heightInPoints.rounded(.down)
        let rasterScale = integralPoints ? 1.0 : settled.deviceScale
        guard settled.deviceScale == settled.deviceScale.rounded(.down), (1...2).contains(settled.deviceScale) else {
            finish(.failure(CaptureFailure.dimensionMismatch))
            return
        }
        configuration.snapshotWidth = NSNumber(value: widthInPoints * rasterScale)
        configuration.afterScreenUpdates = true
        view.takeSnapshot(with: configuration) { [weak self] image, _ in
            guard let self, self.pending != nil else { return }
            guard let raster = image?.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
                self.finish(.failure(CaptureFailure.renderFailed))
                return
            }
            guard raster.width == self.pixels.width * Int(rasterScale),
                  raster.height == self.pixels.height * Int(rasterScale) else {
                self.finish(.failure(CaptureFailure.dimensionMismatch))
                return
            }
            guard let png = self.png(raster) else {
                self.finish(.failure(CaptureFailure.renderFailed))
                return
            }
            self.finish(.success(CapturedPage(png: png, metrics: settled.metrics)))
        }
    }

    private func png(_ image: CGImage) -> Data? {
        guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(data: nil, width: pixels.width, height: pixels.height, bitsPerComponent: 8,
                                      bytesPerRow: 0, space: colorSpace, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        else { return nil }
        context.interpolationQuality = .low
        context.draw(image, in: CGRect(x: 0, y: 0, width: pixels.width, height: pixels.height))
        guard let raster = context.makeImage() else { return nil }
        let output = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(output, UTType.png.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, raster, nil)
        return CGImageDestinationFinalize(destination) ? output as Data : nil
    }
}
