import AppKit
import CoreGraphics

func assemblePDF(_ pages: [(CGImage, ExportSize)]) throws -> Data {
    let bytes = NSMutableData()
    guard let consumer = CGDataConsumer(data: bytes), let context = CGContext(consumer: consumer, mediaBox: nil, nil) else { throw ExportFailure("PDF_FAILED", "Cannot create PDF") }
    for (image, size) in pages {
        var box = CGRect(x: 0, y: 0, width: size.width, height: size.height)
        let media = NSData(bytes: &box, length: MemoryLayout<CGRect>.size)
        context.beginPDFPage([kCGPDFContextMediaBox as String: media] as CFDictionary)
        context.draw(image, in: box)
        context.endPDFPage()
    }
    context.closePDF()
    return bytes as Data
}
