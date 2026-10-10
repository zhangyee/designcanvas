import AppKit
import Foundation

NSApplication.shared.setActivationPolicy(.prohibited)
Task.detached {
    while let line = readLine() {
        let response: ExportResponse
        do {
            guard line.utf8.count <= 4_194_304 else { throw ExportFailure("INVALID_INPUT", "Request too large") }
            let request = try JSONDecoder().decode(ExportRequest.self, from: Data(line.utf8))
            response = await Exporter().export(request)
        } catch { response = ExportResponse(results: [], error: ExportFailure("INVALID_INPUT", "Invalid export request")) }
        do {
            var bytes = try JSONEncoder().encode(response); bytes.append(10)
            try FileHandle.standardOutput.write(contentsOf: bytes)
        } catch { try? FileHandle.standardError.write(contentsOf: Data("Unable to write export response\n".utf8)) }
    }
    exit(0)
}
RunLoop.main.run()
