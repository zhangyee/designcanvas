import XCTest
import Foundation
@testable import DesignCanvasExporter

final class SecureDirectoryTests: XCTestCase {
    func fixture() throws -> (URL, URL) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let canonical = root.appendingPathComponent(".designcanvas")
        try FileManager.default.createDirectory(at: canonical, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: root) }
        return (root, canonical)
    }
    func empty(_ canonical: URL) throws { XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: canonical.path), []) }
    func swap(_ path: URL, to canonical: URL) throws -> URL {
        let moved = path.appendingPathExtension("moved")
        try FileManager.default.moveItem(at: path, to: moved)
        try FileManager.default.createSymbolicLink(atPath: path.path, withDestinationPath: canonical.path)
        return moved
    }
    func testRejectsParentSwapBeforeWalkAndCanonicalCaseAlias() throws {
        let (root, canonical) = try fixture()
        let forbidden = try SecureDirectory.open(canonical.path)
        let parent = root.appendingPathComponent("parent")
        try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: true)
        _ = try swap(parent, to: canonical)
        XCTAssertThrowsError(try SecureDirectory.open(parent.appendingPathComponent("new/deep").path, create: true, excluding: forbidden))
        let alias = root.appendingPathComponent(".DESIGNCANVAS")
        if FileManager.default.fileExists(atPath: alias.path) {
            XCTAssertThrowsError(try SecureDirectory.open(alias.appendingPathComponent("new/deep").path, create: true, excluding: forbidden))
        }
        try empty(canonical)
    }
    func testAlreadyOpenedParentRemainsAnchoredAfterExchangeDuringWalk() throws {
        let (root, canonical) = try fixture()
        let forbidden = try SecureDirectory.open(canonical.path)
        let base = try SecureDirectory.open(root.path, excluding: forbidden)
        let parent = try base.descend("parent", create: true)
        let moved = try swap(root.appendingPathComponent("parent"), to: canonical)
        let output = try parent.descend("new", create: true).descend("deep", create: true)
        try output.publish(Data("image".utf8), named: "board.png")
        XCTAssertEqual(try Data(contentsOf: moved.appendingPathComponent("new/deep/board.png")), Data("image".utf8))
        try empty(canonical)
    }
    func testChildSwapDuringWalkIsRejectedWithoutCanonicalMutation() throws {
        let (root, canonical) = try fixture()
        let forbidden = try SecureDirectory.open(canonical.path)
        let parent = try SecureDirectory.open(root.path, excluding: forbidden)
        try FileManager.default.createSymbolicLink(atPath: root.appendingPathComponent("child").path, withDestinationPath: canonical.path)
        XCTAssertThrowsError(try parent.descend("child", create: true).descend("deep", create: true))
        try empty(canonical)
    }
    func testPublicationAndManifestRemainAnchoredAcrossOutputExchange() throws {
        let (root, canonical) = try fixture()
        let forbidden = try SecureDirectory.open(canonical.path)
        let path = root.appendingPathComponent("output")
        let output = try SecureDirectory.open(path.path, create: true, excluding: forbidden)
        let pending = try output.prepare(Data("png".utf8), named: "board.png")
        let moved = try swap(path, to: canonical)
        try pending.commit()
        try output.publish(Data("pdf".utf8), named: "export.pdf")
        try output.publish(Data("{\"schemaVersion\":1}".utf8), named: "manifest.json")
        XCTAssertEqual(try Data(contentsOf: moved.appendingPathComponent("board.png")), Data("png".utf8))
        XCTAssertEqual(try Data(contentsOf: moved.appendingPathComponent("export.pdf")), Data("pdf".utf8))
        XCTAssertEqual(try Data(contentsOf: moved.appendingPathComponent("manifest.json")), Data("{\"schemaVersion\":1}".utf8))
        try empty(canonical)
    }
    func testNoClobberAndLeafSymlinksNeverModifyTheirTargets() throws {
        let (root, canonical) = try fixture()
        let forbidden = try SecureDirectory.open(canonical.path)
        let output = try SecureDirectory.open(root.path, excluding: forbidden)
        try output.publish(Data("original".utf8), named: "board.png")
        XCTAssertThrowsError(try output.publish(Data("replacement".utf8), named: "board.png"))
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent("board.png")), Data("original".utf8))
        try FileManager.default.createSymbolicLink(atPath: root.appendingPathComponent("manifest.json").path, withDestinationPath: canonical.appendingPathComponent("manifest.json").path)
        XCTAssertThrowsError(try output.publish(Data("manifest".utf8), named: "manifest.json"))
        XCTAssertThrowsError(try output.publish(Data(), named: "../escape"))
        try empty(canonical)
    }
}
