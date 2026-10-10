import XCTest
import Foundation
import Darwin
@testable import DesignCanvasExporter

final class SecureDirectoryTests: XCTestCase {
    func testFailedCleanupNeverClaimsThePublishedFileWasRolledBack() throws {
        let (root, canonical) = try fixture(), path = root.appendingPathComponent("output")
        let output = try SecureDirectory.open(path.path, create: true, excluding: SecureDirectory.open(canonical.path))
        try output.publish(Data("success".utf8), named: "success.png")
        XCTAssertEqual(chmod(path.path, 0o000), 0)
        defer { _ = chmod(path.path, 0o700) }
        XCTAssertThrowsError(try output.finish()) { error in
            XCTAssertEqual((error as? ExportFailure)?.code, "ROLLBACK_FAILED")
        }
        XCTAssertFalse(output.rolledBack)
        XCTAssertTrue(output.aborted)
        XCTAssertEqual(output.affectedDestinations, [output.displayPath + "/success.png"])
        XCTAssertEqual(chmod(path.path, 0o700), 0)
        XCTAssertEqual(try Data(contentsOf: path.appendingPathComponent("success.png")), Data("success".utf8))
        XCTAssertThrowsError(try output.publish(Data(), named: "later.png"))
    }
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
        // An aborted batch is terminal; a subsequent export opens a new capability.
        let nextBatch = try SecureDirectory.open(root.path, excluding: SecureDirectory.open(canonical.path))
        try nextBatch.publish(Data("manifest".utf8), named: "manifest.json")
        let moved = try swap(root, to: canonical)
        // Same-uid directory relocation is outside prevention guarantees, but a
        // final validation must detect it and remove this batch's own publication.
        XCTAssertThrowsError(try nextBatch.finish()) { error in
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
    func testRejectsUntrustedMutationACLsBeforeCreatingOutput() throws {
        let (root, canonical) = try fixture()
        let forbidden = try SecureDirectory.open(canonical.path)
        let entries = [
            "everyone allow read,write,execute,delete,delete_child,file_inherit,directory_inherit",
            "everyone allow append", "everyone allow delete", "everyone allow delete_child",
            "everyone allow writeattr", "everyone allow writeextattr", "everyone allow writesecurity", "everyone allow chown",
            "everyone allow write,file_inherit,directory_inherit,only_inherit",
            "group:staff allow write", "user:nobody allow write"
        ]
        for (index, entry) in entries.enumerated() {
            let parent = root.appendingPathComponent("acl-\(index)")
            try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: false)
            XCTAssertEqual(chmod(parent.path, 0o755), 0)
            try fileSystemCommand("/bin/chmod", ["+a", entry, parent.path])
            let listing = try fileSystemCommand("/bin/ls", ["-lde", parent.path])
            XCTAssertTrue(listing.contains("0: ") && listing.contains("allow"), listing)
            XCTAssertEqual((try FileManager.default.attributesOfItem(atPath: parent.path)[.posixPermissions] as? NSNumber)?.intValue, 0o755)
            XCTAssertThrowsError(try SecureDirectory.open(parent.appendingPathComponent("output").path, create: true, excluding: forbidden), entry) { error in
                XCTAssertEqual((error as? ExportFailure)?.code, "UNSAFE_PATH")
            }
            XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: parent.path), [], entry)
        }
    }
    func testAllowsDenyAndTrustedACLsButClearsInheritedACLsOnPrivateObjects() throws {
        let (root, canonical) = try fixture()
        let parent = root.appendingPathComponent("safe-acl")
        try FileManager.default.createDirectory(at: parent, withIntermediateDirectories: false)
        try fileSystemCommand("/bin/chmod", ["+a", "everyone deny delete", parent.path])
        defer { _ = try? fileSystemCommand("/bin/chmod", ["-N", parent.path]) }
        for entry in ["everyone allow read,execute,file_inherit,directory_inherit", "user:\(NSUserName()) allow write,append,delete,file_inherit,directory_inherit", "user:root allow write,file_inherit,directory_inherit"] {
            try fileSystemCommand("/bin/chmod", ["+a", entry, parent.path])
        }
        let outputPath = parent.appendingPathComponent("output")
        let output = try SecureDirectory.open(outputPath.path, create: true, excluding: SecureDirectory.open(canonical.path))
        XCTAssertFalse(try fileSystemCommand("/bin/ls", ["-lde", outputPath.path]).contains("0: "))
        // Existing safe ACLs remain intact; a fresh publication must still strip
        // inheritance on its own staging/source objects.
        try fileSystemCommand("/bin/chmod", ["+a", "everyone allow read,execute,file_inherit,directory_inherit", outputPath.path])
        let pending = try output.prepare(Data("trusted".utf8), named: "board.png")
        let staging = try XCTUnwrap(FileManager.default.contentsOfDirectory(at: outputPath, includingPropertiesForKeys: nil).first)
        for item in [staging, staging.appendingPathComponent("payload")] {
            let listing = try fileSystemCommand("/bin/ls", ["-lde", item.path])
            XCTAssertFalse(listing.contains("0: "), listing)
        }
        try pending.commit()
        _ = try output.finish()
        XCTAssertEqual(try Data(contentsOf: outputPath.appendingPathComponent("board.png")), Data("trusted".utf8))
        XCTAssertFalse(try fileSystemCommand("/bin/ls", ["-le", outputPath.appendingPathComponent("board.png").path]).contains("0: "))
        XCTAssertTrue(try fileSystemCommand("/bin/ls", ["-lde", parent.path]).contains("deny delete"))
    }
    func testMutationACLAddedAfterOpenIsRejectedAtEveryPublicationBoundary() throws {
        for boundary in ["prepare", "commit", "finish"] {
            let (root, canonical) = try fixture(), outputPath = root.appendingPathComponent("output")
            let output = try SecureDirectory.open(outputPath.path, create: true, excluding: SecureDirectory.open(canonical.path))
            try output.publish(Data("earlier".utf8), named: "earlier.png")
            let pending = boundary == "commit" ? try output.prepare(Data("later".utf8), named: "later.png") : nil
            try fileSystemCommand("/bin/chmod", ["+a", "everyone allow write,delete_child", outputPath.path])
            XCTAssertThrowsError(try {
                switch boundary {
                case "prepare": _ = try output.prepare(Data(), named: "later.png")
                case "commit": try pending!.commit()
                default: _ = try output.finish()
                }
            }(), boundary) { error in XCTAssertEqual((error as? ExportFailure)?.code, "UNSAFE_PATH") }
            XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: outputPath.path), [], boundary)
        }
    }
    func testStagingSourceAndPublishedMutationACLsAbortAndCleanTheBatch() throws {
        for target in ["staging", "source", "published"] {
            let (root, canonical) = try fixture(), outputPath = root.appendingPathComponent("output")
            let output = try SecureDirectory.open(outputPath.path, create: true, excluding: SecureDirectory.open(canonical.path))
            try output.publish(Data("earlier".utf8), named: "earlier.png")
            let pending = try output.prepare(Data("later".utf8), named: "later.png")
            let staging = try XCTUnwrap(FileManager.default.contentsOfDirectory(at: outputPath, includingPropertiesForKeys: nil).first { $0.lastPathComponent.hasPrefix(".export-") })
            if target == "published" { try pending.commit() }
            let path = target == "staging" ? staging : target == "source" ? staging.appendingPathComponent("payload") : outputPath.appendingPathComponent("later.png")
            try fileSystemCommand("/bin/chmod", ["+a", "everyone allow write", path.path])
            XCTAssertThrowsError(try {
                if target == "published" { _ = try output.finish() } else { try pending.commit() }
            }(), target)
            XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: outputPath.path), [], target)
        }
    }
    func testRolledBackBatchCannotResumeAfterPermissionsAreRestored() throws {
        let (root, canonical) = try fixture(), path = root.appendingPathComponent("output")
        let output = try SecureDirectory.open(path.path, create: true, excluding: SecureDirectory.open(canonical.path))
        try output.publish(Data("earlier".utf8), named: "earlier.png")
        XCTAssertEqual(chmod(path.path, 0o777), 0)
        XCTAssertThrowsError(try output.finish())
        XCTAssertEqual(chmod(path.path, 0o700), 0)
        XCTAssertThrowsError(try output.publish(Data("later".utf8), named: "later.png"))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: path.path), [])
    }
}
