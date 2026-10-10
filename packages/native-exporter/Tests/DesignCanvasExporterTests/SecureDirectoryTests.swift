import XCTest
import Foundation
import Darwin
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
    func testAlreadyOpenedParentDetectsExchangeBeforeCreatingDescendants() throws {
        let (root, canonical) = try fixture()
        let forbidden = try SecureDirectory.open(canonical.path)
        let base = try SecureDirectory.open(root.path, excluding: forbidden)
        let parent = try base.descend("parent", create: true)
        let moved = try swap(root.appendingPathComponent("parent"), to: canonical)
        XCTAssertThrowsError(try parent.descend("new", create: true).descend("deep", create: true)) { error in
            XCTAssertEqual((error as? ExportFailure)?.code, "OUTPUT_DIRECTORY_MOVED")
        }
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: moved.path), [])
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
    func testExchangeBeforeCommitRollsBackBatchAndPrivateStaging() throws {
        let (root, canonical) = try fixture()
        let forbidden = try SecureDirectory.open(canonical.path)
        let path = root.appendingPathComponent("output")
        let output = try SecureDirectory.open(path.path, create: true, excluding: forbidden)
        try output.publish(Data("earlier".utf8), named: "earlier.png")
        try Data("user file".utf8).write(to: path.appendingPathComponent("existing.txt"))
        let pending = try output.prepare(Data("png".utf8), named: "board.png")
        let moved = try swap(path, to: canonical)
        XCTAssertThrowsError(try pending.commit()) { error in
            XCTAssertEqual((error as? ExportFailure)?.code, "OUTPUT_DIRECTORY_MOVED")
        }
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: moved.path), ["existing.txt"])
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
    func testMoveAfterPublicationCleansOnlyBatchOwnedInodes() throws {
        let (root, canonical) = try fixture()
        let outputPath = root.appendingPathComponent("output")
        let output = try SecureDirectory.open(outputPath.path, create: true, excluding: SecureDirectory.open(canonical.path))
        try output.publish(Data("png".utf8), named: "board.png")
        try output.publish(Data("{}".utf8), named: "manifest.json")
        // A preexisting/user replacement must not be deleted by batch rollback.
        try FileManager.default.removeItem(at: outputPath.appendingPathComponent("board.png"))
        try Data("user replacement".utf8).write(to: outputPath.appendingPathComponent("board.png"))
        let moved = canonical.appendingPathComponent("moved")
        try FileManager.default.moveItem(at: outputPath, to: moved)
        XCTAssertThrowsError(try output.prepare(Data(), named: "later.png")) { error in
            XCTAssertEqual((error as? ExportFailure)?.code, "OUTPUT_DIRECTORY_MOVED")
        }
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: moved.path), ["board.png"])
        XCTAssertEqual(try Data(contentsOf: moved.appendingPathComponent("board.png")), Data("user replacement".utf8))
    }
    func testReplacedTemporarySourceCannotPublishAttackerBytes() throws {
        let (root, canonical) = try fixture()
        let output = try SecureDirectory.open(root.path, excluding: SecureDirectory.open(canonical.path))
        let pending = try output.prepare(Data("trusted".utf8), named: "board.png")
        let temporary = try XCTUnwrap(FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil).first { $0.lastPathComponent.hasPrefix(".export-") })
        let isDirectory = try temporary.resourceValues(forKeys: [.isDirectoryKey]).isDirectory == true
        let source = isDirectory ? temporary.appendingPathComponent("payload") : temporary
        try FileManager.default.removeItem(at: source)
        try Data("attacker".utf8).write(to: source)
        XCTAssertThrowsError(try pending.commit())
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("board.png").path))
        try empty(canonical)
    }
    func testReplacedStagingNameIsRejectedAndOriginalPrivateDirectoryIsCleaned() throws {
        let (root, canonical) = try fixture()
        let output = try SecureDirectory.open(root.path, excluding: SecureDirectory.open(canonical.path))
        let pending = try output.prepare(Data("trusted".utf8), named: "board.png")
        let stage = try XCTUnwrap(FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil).first { $0.lastPathComponent.hasPrefix(".export-") })
        let moved = stage.appendingPathExtension("moved")
        try FileManager.default.moveItem(at: stage, to: moved)
        try FileManager.default.createDirectory(at: stage, withIntermediateDirectories: false)
        try Data("attacker".utf8).write(to: stage.appendingPathComponent("payload"))
        XCTAssertThrowsError(try pending.commit()) { error in
            XCTAssertEqual((error as? ExportFailure)?.code, "OUTPUT_SOURCE_CHANGED")
        }
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("board.png").path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: moved.path))
        XCTAssertEqual(try Data(contentsOf: stage.appendingPathComponent("payload")), Data("attacker".utf8))
    }
    func testInPlaceSourceTamperingAndPostPublicationChangesCannotPassFinalValidation() throws {
        let (root, canonical) = try fixture()
        let output = try SecureDirectory.open(root.path, excluding: SecureDirectory.open(canonical.path))
        let pending = try output.prepare(Data("trusted".utf8), named: "board.png")
        let stage = try XCTUnwrap(FileManager.default.contentsOfDirectory(at: root, includingPropertiesForKeys: nil).first { $0.lastPathComponent.hasPrefix(".export-") })
        let handle = try FileHandle(forWritingTo: stage.appendingPathComponent("payload"))
        try handle.write(contentsOf: Data("changed".utf8)); try handle.close()
        XCTAssertThrowsError(try pending.commit())
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent("board.png").path))
        try output.publish(Data("manifest".utf8), named: "manifest.json")
        let moved = try swap(root, to: canonical)
        // Same-uid directory relocation is outside prevention guarantees, but a
        // final validation must detect it and remove this batch's own publication.
        XCTAssertThrowsError(try output.finish()) { error in
            XCTAssertEqual((error as? ExportFailure)?.code, "OUTPUT_DIRECTORY_MOVED")
        }
        XCTAssertFalse(FileManager.default.fileExists(atPath: moved.appendingPathComponent("manifest.json").path))
        addTeardownBlock { try? FileManager.default.removeItem(at: moved) }
    }
    func testRejectsWritableAncestorsWithoutStickyAndForeignOwnedOutput() throws {
        let (root, canonical) = try fixture()
        let forbidden = try SecureDirectory.open(canonical.path)
        for mode: mode_t in [0o777, 0o775] {
            let parent = root.appendingPathComponent("mutable-\(mode)")
            try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: false)
            XCTAssertEqual(chmod(parent.path, mode), 0)
            XCTAssertThrowsError(try SecureDirectory.open(parent.appendingPathComponent("output").path, create: true, excluding: forbidden))
            XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: parent.path), [])
        }
        XCTAssertThrowsError(try SecureDirectory.open("/private/tmp", excluding: forbidden))
    }
    func testStickyTmpAllowsOwnedPrivateOutputAndPublicationSources() throws {
        let (_, canonical) = try fixture()
        let path = URL(fileURLWithPath: "/private/tmp/dc-export-\(UUID().uuidString)/nested")
        addTeardownBlock { try? FileManager.default.removeItem(at: path.deletingLastPathComponent()) }
        let output = try SecureDirectory.open(path.path, create: true, excluding: SecureDirectory.open(canonical.path))
        let pending = try output.prepare(Data("png".utf8), named: "board.png")
        let entries = try FileManager.default.contentsOfDirectory(at: path, includingPropertiesForKeys: [.isDirectoryKey])
        let stage = try XCTUnwrap(entries.first)
        XCTAssertEqual(try stage.resourceValues(forKeys: [.isDirectoryKey]).isDirectory, true)
        for privatePath in [path, path.deletingLastPathComponent(), stage] {
            XCTAssertEqual((try FileManager.default.attributesOfItem(atPath: privatePath.path)[.posixPermissions] as? NSNumber)?.intValue, 0o700)
        }
        XCTAssertEqual((try FileManager.default.attributesOfItem(atPath: stage.appendingPathComponent("payload").path)[.posixPermissions] as? NSNumber)?.intValue, 0o600)
        try pending.commit()
        XCTAssertEqual(try output.finish(), path.path)
        XCTAssertEqual(try Data(contentsOf: URL(fileURLWithPath: output.displayPath).appendingPathComponent("board.png")), Data("png".utf8))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: path.path), ["board.png"])
    }
}
