import AppKit
import Foundation

private struct Response: Encodable {
    let ok: Bool
    let png: Data?
    let metrics: [CaptionBounds]?
    let code: String?

    static func error(_ failure: CaptureFailure) -> Response {
        Response(ok: false, png: nil, metrics: nil, code: failure.rawValue)
    }
}

private struct RequestReader {
    private let limit = 4096
    private var buffer = Data()
    private var chunk = [UInt8](repeating: 0, count: 1024)

    mutating func next() throws -> Data? {
        while true {
            if let newline = buffer.firstIndex(of: 10) {
                let line = buffer.prefix(upTo: newline)
                buffer.removeSubrange(...newline)
                guard line.count <= limit else { throw CaptureFailure.invalidRequest }
                return line
            }
            guard buffer.count <= limit else { throw CaptureFailure.invalidRequest }
            let count = Darwin.read(STDIN_FILENO, &chunk, chunk.count)
            if count == 0 { return nil }
            if count < 0 {
                if errno == EINTR { continue }
                throw CaptureFailure.invalidRequest
            }
            buffer.append(contentsOf: chunk.prefix(count))
        }
    }
}

guard CommandLine.arguments.count == 1 else { exit(2) }
NSApplication.shared.setActivationPolicy(.prohibited)
Task.detached {
    let renderer = await CaptureRenderer()
    let decoder = JSONDecoder()
    let encoder = JSONEncoder()
    encoder.outputFormatting = .withoutEscapingSlashes
    let output = FileHandle.standardOutput
    var reader = RequestReader()
    func write(_ response: Response) throws {
        var bytes = try encoder.encode(response)
        bytes.append(10)
        try output.write(contentsOf: bytes)
    }

    do {
        while let line = try reader.next() {
            let response: Response
            if let request = try? decoder.decode(CaptureRequest.self, from: line) {
                do {
                    let capture = try await renderer.capture(request)
                    response = Response(ok: true, png: capture.png, metrics: capture.metrics, code: nil)
                } catch {
                    response = .error((error as? CaptureFailure) ?? .renderFailed)
                }
            } else {
                response = .error(.invalidRequest)
            }
            try write(response)
        }
    } catch {
        if let failure = error as? CaptureFailure { try? write(.error(failure)) }
        exit(1)
    }
    exit(0)
}
RunLoop.main.run()
