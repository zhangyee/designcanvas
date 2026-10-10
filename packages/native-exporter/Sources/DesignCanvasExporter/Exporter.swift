import AppKit
import WebKit
import Darwin

struct ExportSize: Codable, Equatable { var width: Double; var height: Double }
struct ExportBoard: Codable { var artboardId: String; var artboardRevision: Int; var projection: String; var width: Double; var height: Double }
struct ExportAsset: Codable { var file: String; var mimeType: String }
struct ExportRequest: Codable {
    var schemaVersion: Int; var taskId: String; var taskRevision: Int
    var inputRoot: String; var canonicalRoot: String; var outputDirectory: String; var format: String; var scale: Int
    var timeoutMs: Int; var artboards: [ExportBoard]; var assets: [String: ExportAsset]
    var preparationResults: [ExportResult]? = nil
    var artboardOrder: [String]? = nil
}
struct ExportFailure: Error, Codable {
    var code: String; var message: String
    init(_ code: String, _ message: String) { self.code = code; self.message = message }
}
struct ExportResult: Codable {
    var artboardId: String; var taskRevision: Int; var artboardRevision: Int?; var destination: String
    var logicalSize: ExportSize?; var pixelSize: ExportSize?; var ok: Bool; var error: ExportFailure?
}
struct ExportResponse: Codable {
    var schemaVersion = 1; var results: [ExportResult]; var error: ExportFailure?
    var manifest: String? = nil; var manifestError: ExportFailure? = nil
    var rolledBack = false
    var affectedDestinations: [String]? = nil
}
struct ExportManifest: Codable {
    var schemaVersion = 1; var taskId: String; var taskRevision: Int; var format: String; var scale: Int
    var results: [ExportResult]; var manifest: String
}

func safeURL(_ path: String) throws -> URL {
    guard path.hasPrefix("/"), !path.contains("\0") else { throw ExportFailure("UNSAFE_PATH", "Absolute local paths required") }
    guard !path.split(separator: "/").contains("..") else { throw ExportFailure("UNSAFE_PATH", "Path traversal is forbidden") }
    // Foundation may shorten /private/var to /var even after resolving symlinks.
    let localPath = path.hasPrefix("/var/") || path.hasPrefix("/tmp/") ? "/private" + path : path
    let url = URL(fileURLWithPath: localPath)
    var current = URL(fileURLWithPath: "/")
    for component in url.pathComponents.dropFirst() {
        current.appendPathComponent(component)
        let values = try current.resourceValues(forKeys: [.isSymbolicLinkKey])
        guard values.isSymbolicLink != true else { throw ExportFailure("UNSAFE_PATH", "Symbolic links are forbidden: \(current.path)") }
    }
    return url
}
func inputFile(_ root: URL, _ name: String) throws -> URL {
    guard !name.isEmpty, !name.contains("/"), !name.contains("\\"), name != ".", name != ".." else { throw ExportFailure("UNSAFE_PATH", "Input must be a direct bundle child") }
    let url = try safeURL(root.appendingPathComponent(name).path)
    guard try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else { throw ExportFailure("UNSAFE_PATH", "Input must be a regular file") }
    return url
}
@MainActor final class Exporter {
    func export(_ request: ExportRequest) async -> ExportResponse {
        var response = ExportResponse(results: [])
        var destination: SecureDirectory?
        do {
            let prepared = request.preparationResults ?? []
            let ids = request.artboards.map(\.artboardId) + prepared.map(\.artboardId)
            let order = request.artboardOrder ?? ids
            guard request.schemaVersion == 1, UUID(uuidString: request.taskId) != nil, (0...9_007_199_254_740_991).contains(request.taskRevision),
                  [1, 2, 3].contains(request.scale), ["png", "pdf"].contains(request.format),
                  (1...30).contains(ids.count), (100...60000).contains(request.timeoutMs),
                  Set(ids).count == ids.count, Set(order) == Set(ids), order.count == ids.count,
                  prepared.allSatisfy({ !$0.ok && $0.error != nil && $0.taskRevision == request.taskRevision && UUID(uuidString: $0.artboardId) != nil }) else { throw ExportFailure("INVALID_INPUT", "Invalid schema, scale, batch, or timeout") }
            let root = try safeURL(request.inputRoot)
            let canonical = try SecureDirectory.open(request.canonicalRoot)
            let output = try SecureDirectory.open(request.outputDirectory, create: true, excluding: canonical)
            destination = output
            var pages: [(CGImage, ExportSize)] = []
            for board in request.artboards {
                let scale = request.format == "pdf" ? 2 : request.scale
                let logicalSize = board.width.isFinite && board.height.isFinite ? ExportSize(width: board.width, height: board.height) : nil
                var result = ExportResult(artboardId: board.artboardId, taskRevision: request.taskRevision, artboardRevision: board.artboardRevision, destination: "", logicalSize: logicalSize, pixelSize: nil, ok: false)
                do {
                    guard UUID(uuidString: board.artboardId) != nil, (0...9_007_199_254_740_991).contains(board.artboardRevision) else { throw ExportFailure("INVALID_INPUT", "Invalid artboard identity or revision") }
                    let pixelWidth = (board.width * Double(scale)).rounded(.up), pixelHeight = (board.height * Double(scale)).rounded(.up)
                    guard board.width > 0, board.height > 0, pixelWidth.isFinite, pixelHeight.isFinite,
                          let width = Int(exactly: pixelWidth), let height = Int(exactly: pixelHeight), width > 0, height > 0 else { throw ExportFailure("INVALID_DIMENSIONS", "Artboard pixel dimensions cannot be represented") }
                    let (pixels, pixelOverflow) = width.multipliedReportingOverflow(by: height)
                    let (_, byteOverflow) = pixels.multipliedReportingOverflow(by: 4)
                    guard !pixelOverflow, !byteOverflow else { throw ExportFailure("INVALID_DIMENSIONS", "Artboard raster byte count cannot be represented") }
                    result.pixelSize = ExportSize(width: pixelWidth, height: pixelHeight)
                    guard board.projection == "\(board.artboardId).dc.html" else { throw ExportFailure("UNSAFE_PATH", "Projection identity mismatch") }
                    let html = try Data(contentsOf: inputFile(root, board.projection))
                    var resources: [String: ExportResource] = ["/index.html": .data(html, "text/html")]
                    for (sha, asset) in request.assets {
                        guard sha.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
                              ["image/png", "image/jpeg", "image/gif", "image/webp", "font/woff", "font/woff2"].contains(asset.mimeType) else { throw ExportFailure("INVALID_ASSET", "Only authorized passive assets are supported") }
                        resources["/assets/\(sha)"] = .file(try inputFile(root, asset.file), asset.mimeType)
                    }
                    _ = try output.validatedPath()
                    let image = try await Renderer().render(board, scale: scale, timeoutMs: request.timeoutMs, resources: resources)
                    guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]) else { throw ExportFailure("PNG_FAILED", "Cannot encode PNG") }
                    if request.format == "png" {
                        try output.publish(png, named: "\(board.artboardId).png")
                    } else {
                        guard let raster = NSBitmapImageRep(data: png)?.cgImage else { throw ExportFailure("PNG_FAILED", "Cannot decode PDF page raster") }
                        pages.append((raster, ExportSize(width: board.width, height: board.height)))
                    }
                    result.ok = true
                } catch {
                    if output.aborted { throw error }
                    result.error = error as? ExportFailure ?? ExportFailure("RENDER_FAILED", error.localizedDescription)
                }
                response.results.append(result)
            }
            if request.format == "pdf", !pages.isEmpty {
                do { try output.publish(assemblePDF(pages), named: "export.pdf") }
                catch {
                    if output.aborted { throw error }
                    for index in response.results.indices where response.results[index].ok { response.results[index].ok = false; response.results[index].error = error as? ExportFailure ?? ExportFailure("WRITE_FAILED", error.localizedDescription) }
                }
            }
            let finalPath = try output.finish()
            let allResults = response.results + prepared.map { item -> ExportResult in
                var item = item
                item.destination = ""
                return item
            }
            response.results = order.compactMap { id in allResults.first(where: { $0.artboardId == id }) }
            for index in response.results.indices {
                response.results[index].destination = "\(finalPath)/\(request.format == "pdf" ? "export.pdf" : "\(response.results[index].artboardId).png")"
            }
            response.manifest = "\(finalPath)/manifest.json"
            let manifest = ExportManifest(taskId: request.taskId, taskRevision: request.taskRevision, format: request.format, scale: request.format == "pdf" ? 2 : request.scale, results: response.results, manifest: response.manifest!)
            do {
                let encoder = JSONEncoder(); encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
                var data = try encoder.encode(manifest); data.append(10)
                try output.publish(data, named: "manifest.json")
            } catch {
                if output.aborted { throw error }
                response.manifestError = ExportFailure("MANIFEST_WRITE_FAILED", "Export files were retained but the manifest could not be published")
            }
            _ = try output.finish()
        } catch {
            let failure = error as? ExportFailure ?? ExportFailure("INVALID_INPUT", error.localizedDescription)
            if let destination, destination.aborted {
                let affected = destination.affectedDestinations
                var results = request.artboards.map { board in
                    let name = request.format == "pdf" ? "export.pdf" : "\(board.artboardId).png"
                    return ExportResult(artboardId: board.artboardId, taskRevision: request.taskRevision, artboardRevision: board.artboardRevision, destination: affected.first { URL(fileURLWithPath: $0).lastPathComponent == name } ?? "", logicalSize: board.width.isFinite && board.height.isFinite ? ExportSize(width: board.width, height: board.height) : nil, pixelSize: nil, ok: false, error: failure)
                } + (request.preparationResults ?? []).map { item in
                    var item = item; item.destination = ""; item.ok = false; item.error = failure; return item
                }
                if let order = request.artboardOrder { results = order.compactMap { id in results.first(where: { $0.artboardId == id }) } }
                response = ExportResponse(results: results, error: failure)
                response.rolledBack = destination.rolledBack
                response.affectedDestinations = affected
                response.manifest = affected.first { URL(fileURLWithPath: $0).lastPathComponent == "manifest.json" }
            } else { response.error = failure }
        }
        return response
    }
}

enum ExportResource { case data(Data, String); case file(URL, String) }
@MainActor final class ResourceHandler: NSObject, WKURLSchemeHandler {
    let resources: [String: ExportResource]
    init(_ resources: [String: ExportResource]) { self.resources = resources }
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, url.scheme == "dc-export", url.host == "bundle", url.query == nil,
              let resource = resources[url.path] else { task.didFailWithError(ExportFailure("BLOCKED_RESOURCE", "Resource is not authorized")); return }
        do {
            switch resource {
            case let .data(data, mime):
                task.didReceive(URLResponse(url: url, mimeType: mime, expectedContentLength: data.count, textEncodingName: mime == "text/html" ? "utf-8" : nil))
                task.didReceive(data)
            case let .file(file, mime):
                let descriptor = Darwin.open(file.path, O_RDONLY | O_NOFOLLOW)
                guard descriptor >= 0 else { throw ExportFailure("UNSAFE_PATH", "Cannot open authorized resource") }
                let handle = FileHandle(fileDescriptor: descriptor, closeOnDealloc: true)
                defer { try? handle.close() }
                var info = stat()
                guard fstat(descriptor, &info) == 0, (info.st_mode & S_IFMT) == S_IFREG, info.st_uid == getuid() else { throw ExportFailure("UNSAFE_PATH", "Resource must be a regular owned file") }
                task.didReceive(URLResponse(url: url, mimeType: mime, expectedContentLength: Int(info.st_size), textEncodingName: nil))
                while let chunk = try handle.read(upToCount: 1024 * 1024), !chunk.isEmpty { task.didReceive(chunk) }
            }
            task.didFinish()
        } catch { task.didFailWithError(error) }
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

@MainActor private final class Renderer: NSObject, WKNavigationDelegate {
    var webView: WKWebView?
    var pending: CheckedContinuation<CGImage, Error>?
    var timer: DispatchWorkItem?
    var board: ExportBoard?
    var scale = 1
    func finish(_ result: Result<CGImage, Error>) {
        guard let continuation = pending else { return }
        pending = nil; timer?.cancel(); webView?.stopLoading(); webView?.navigationDelegate = nil; webView = nil
        continuation.resume(with: result)
    }
    func render(_ board: ExportBoard, scale: Int, timeoutMs: Int, resources: [String: ExportResource]) async throws -> CGImage {
        self.board = board; self.scale = scale
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.setURLSchemeHandler(ResourceHandler(resources), forURLScheme: "dc-export")
        let blocker = try await WKContentRuleListStore.default().compileContentRuleList(forIdentifier: "DesignCanvasLocalOnly", encodedContentRuleList: "[{\"trigger\":{\"url-filter\":\".*\"},\"action\":{\"type\":\"block\"}},{\"trigger\":{\"url-filter\":\"^dc-export://bundle/\"},\"action\":{\"type\":\"ignore-previous-rules\"}},{\"trigger\":{\"url-filter\":\"^data:\"},\"action\":{\"type\":\"ignore-previous-rules\"}}]")
        if let blocker { configuration.userContentController.add(blocker) }
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: board.width, height: board.height), configuration: configuration)
        webView = view; view.navigationDelegate = self
        return try await withCheckedThrowingContinuation { continuation in
            pending = continuation
            let timeout = DispatchWorkItem { [weak self] in self?.finish(.failure(ExportFailure("RENDER_TIMEOUT", "Artboard did not become render-ready"))) }
            timer = timeout; DispatchQueue.main.asyncAfter(deadline: .now() + Double(timeoutMs) / 1000, execute: timeout)
            view.load(URLRequest(url: URL(string: "dc-export://bundle/index.html")!))
        }
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.request.url?.absoluteString == "dc-export://bundle/index.html" && action.targetFrame?.isMainFrame == true ? .allow : .cancel)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(.failure(error)) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish(.failure(error)) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { finish(.failure(ExportFailure("WEBKIT_TERMINATED", "WebKit process terminated"))) }
    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        // App-owned isolated-world code is the only executable script. Page scripts stay disabled.
        view.callAsyncJavaScript("await document.fonts.ready; await Promise.all(Array.from(document.images, image => image.decode())); document.documentElement.dataset.dcRenderReady = 'true'; return document.documentElement.dataset.dcRenderReady;", arguments: [:], in: nil, in: .defaultClient) { [weak self] result in
            guard let self, self.pending != nil, let board = self.board else { return }
            switch result {
            case .failure(let error): self.finish(.failure(error))
            case .success(let signal):
                guard signal as? String == "true" else { self.finish(.failure(ExportFailure("NOT_READY", "Missing render-ready signal"))); return }
                let config = WKSnapshotConfiguration(); config.rect = CGRect(x: 0, y: 0, width: board.width, height: board.height); config.snapshotWidth = NSNumber(value: board.width * Double(self.scale)); config.afterScreenUpdates = true
                view.takeSnapshot(with: config) { [weak self] image, error in
                    guard let self, self.pending != nil else { return }
                    guard let image, let cg = image.cgImage(forProposedRect: nil, context: nil, hints: nil),
                          let context = CGContext(data: nil, width: Int((board.width * Double(self.scale)).rounded(.up)), height: Int((board.height * Double(self.scale)).rounded(.up)), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { self.finish(.failure(error ?? ExportFailure("SNAPSHOT_FAILED", "Cannot capture artboard"))); return }
                    context.draw(cg, in: CGRect(x: 0, y: 0, width: context.width, height: context.height))
                    guard let output = context.makeImage() else { self.finish(.failure(ExportFailure("SNAPSHOT_FAILED", "Cannot size snapshot"))); return }
                    self.finish(.success(output))
                }
            }
        }
    }
}
