import Foundation
import Darwin
import CryptoKit
import CMembership

private struct FileIdentity: Equatable {
    let device: dev_t
    let inode: ino_t
    init(_ info: stat) { device = info.st_dev; inode = info.st_ino }
}
private final class Descriptor {
    let value: Int32
    init(_ value: Int32) throws {
        guard value >= 0 else { throw ExportFailure("UNSAFE_PATH", "Cannot open a safe filesystem entry") }
        self.value = value
    }
    deinit { Darwin.close(value) }
    func info() throws -> stat {
        var info = stat()
        guard fstat(value, &info) == 0 else { throw ExportFailure("UNSAFE_PATH", "Cannot inspect descriptor") }
        return info
    }
    func path() throws -> String {
        var buffer = [CChar](repeating: 0, count: Int(MAXPATHLEN))
        guard fcntl(value, F_GETPATH, &buffer) == 0 else { throw ExportFailure("OUTPUT_DIRECTORY_MOVED", "Output directory is no longer at its original path") }
        return String(cString: buffer)
    }
    func validateACL(requireEmpty: Bool = false) throws {
        guard let acl = acl_get_fd_np(value, ACL_TYPE_EXTENDED) else {
            // Darwin uses ENOENT when this valid, held inode has no extended ACL.
            if errno == ENOENT { return }
            throw ExportFailure("UNSAFE_PATH", "Cannot inspect filesystem ACL")
        }
        defer { acl_free(UnsafeMutableRawPointer(acl)) }
        guard acl_valid(acl) == 0 else { throw ExportFailure("UNSAFE_PATH", "Invalid filesystem ACL") }
        let readPermissions = [ACL_READ_DATA, ACL_EXECUTE, ACL_READ_ATTRIBUTES, ACL_READ_EXTATTRIBUTES, ACL_READ_SECURITY, ACL_SYNCHRONIZE]
            .reduce(acl_permset_mask_t(0)) { $0 | acl_permset_mask_t($1.rawValue) }
        var entryID = Int32(ACL_FIRST_ENTRY.rawValue)
        while true {
            var entry: acl_entry_t?
            if acl_get_entry(acl, entryID, &entry) != 0 {
                // Darwin returns EINVAL at the end of a valid ACL (including an
                // empty ACL), unlike the POSIX/Linux success/end convention.
                guard errno == EINVAL else { throw ExportFailure("UNSAFE_PATH", "Cannot enumerate filesystem ACL") }
                return
            }
            entryID = Int32(ACL_NEXT_ENTRY.rawValue)
            guard let entry, !requireEmpty else { throw ExportFailure("UNSAFE_PATH", "Private export object retained an inherited ACL") }
            var tag = ACL_UNDEFINED_TAG
            guard acl_get_tag_type(entry, &tag) == 0 else { throw ExportFailure("UNSAFE_PATH", "Cannot inspect ACL entry") }
            // DENY entries do not grant authority; home/system deny-delete
            // entries are compatible with a trusted output ancestry.
            if tag == ACL_EXTENDED_DENY { continue }
            var permissions: acl_permset_mask_t = 0
            guard tag == ACL_EXTENDED_ALLOW, acl_get_permset_mask_np(entry, &permissions) == 0 else { throw ExportFailure("UNSAFE_PATH", "Cannot inspect ACL permissions") }
            if permissions & ~readPermissions == 0 { continue }
            guard let qualifier = acl_get_qualifier(entry) else { throw ExportFailure("UNSAFE_PATH", "Cannot inspect ACL principal") }
            defer { acl_free(qualifier) }
            var principal: id_t = 0, kind: Int32 = 0
            // Groups (including staff/everyone), unknown principals and other
            // users are untrusted. Check even inherit-only ALLOW entries: their
            // mutation rights can become effective on newly created children.
            guard mbr_uuid_to_id(qualifier.assumingMemoryBound(to: UInt8.self), &principal, &kind) == 0,
                  kind == ID_TYPE_UID, principal == 0 || principal == geteuid() else {
                throw ExportFailure("UNSAFE_PATH", "Filesystem ACL grants mutation rights to an untrusted principal")
            }
        }
    }
    func clearInheritedACL() throws {
        guard let empty = acl_init(0) else { throw ExportFailure("UNSAFE_PATH", "Cannot allocate a private ACL") }
        defer { acl_free(UnsafeMutableRawPointer(empty)) }
        guard acl_set_fd_np(value, empty, ACL_TYPE_EXTENDED) == 0 else { throw ExportFailure("UNSAFE_PATH", "Cannot clear inherited export ACL") }
        try validateACL(requireEmpty: true)
    }
    func validatePrivate(_ type: mode_t, mode: mode_t) throws {
        let info = try info()
        guard info.st_mode & S_IFMT == type, info.st_uid == geteuid(), info.st_mode & 0o777 == mode else {
            throw ExportFailure("OUTPUT_SOURCE_CHANGED", "Publication source must remain private")
        }
        try validateACL()
    }
}
private func childIdentity(_ parent: Int32, _ name: String) throws -> FileIdentity {
    var info = stat()
    guard fstatat(parent, name, &info, AT_SYMLINK_NOFOLLOW) == 0 else { throw ExportFailure("UNSAFE_PATH", "Cannot inspect a created filesystem entry") }
    return FileIdentity(info)
}
private func matches(_ parent: Int32, _ name: String, _ identity: FileIdentity) -> Bool {
    var info = stat()
    return fstatat(parent, name, &info, AT_SYMLINK_NOFOLLOW) == 0 && FileIdentity(info) == identity
}
private func digest(_ file: Descriptor) throws -> SHA256.Digest {
    try file.validatePrivate(S_IFREG, mode: 0o600)
    var hash = SHA256(), offset: off_t = 0, buffer = [UInt8](repeating: 0, count: 65536)
    while true {
        let count = pread(file.value, &buffer, buffer.count, offset)
        if count < 0 && errno == EINTR { continue }
        guard count >= 0 else { throw ExportFailure("OUTPUT_SOURCE_CHANGED", "Cannot verify publication content") }
        if count == 0 { break }
        hash.update(data: Data(buffer.prefix(count))); offset += off_t(count)
    }
    return hash.finalize()
}
private struct PublishedFile {
    let name: String
    let file: Descriptor // Retain the inode until batch completion/rollback (no inode reuse).
    let identity: FileIdentity
    let hash: SHA256.Digest
    func verify(in directory: Int32) throws {
        guard matches(directory, name, identity) else { throw ExportFailure("OUTPUT_SOURCE_CHANGED", "Published file identity changed") }
        let actual = try Descriptor(openat(directory, name, O_RDONLY | O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC))
        guard FileIdentity(try actual.info()) == identity, try digest(actual) == hash else { throw ExportFailure("OUTPUT_SOURCE_CHANGED", "Published content changed") }
    }
}

/// Descriptor-relative writes protect against cross-account path substitution.
/// Path checks detect ordinary moves; they cannot atomically exclude a malicious
/// same-uid process, which already has direct access to canonical files (§4.3).
final class SecureDirectory {
    private let handle: Descriptor
    fileprivate var descriptor: Int32 { handle.value }
    let displayPath: String
    private let identity: FileIdentity
    private let canonical: SecureDirectory?
    private let parent: SecureDirectory?
    private var published: [PublishedFile] = []
    private var rollbackFailure: ExportFailure?
    private(set) var affectedDestinations: [String] = []
    var aborted: Bool { rollbackFailure != nil }
    var rolledBack: Bool { aborted && affectedDestinations.isEmpty && rollbackFailure?.code != "ROLLBACK_FAILED" }

    private init(handle: Descriptor, canonical: SecureDirectory?, parent: SecureDirectory? = nil) throws {
        let info = try handle.info()
        let identity = FileIdentity(info)
        guard identity != canonical?.identity else { throw ExportFailure("UNSAFE_PATH", "Export destination enters canonical storage") }
        try Self.validatePermissions(info)
        try handle.validateACL()
        self.handle = handle; self.identity = identity; self.canonical = canonical; self.parent = parent
        displayPath = try handle.path()
    }
    private static func validatePermissions(_ info: stat) throws {
        // Root-owned system ancestors are trusted. Sticky directories only protect
        // child entries when their owner and the child owner are root/current uid.
        guard info.st_mode & S_IFMT == S_IFDIR, info.st_uid == 0 || info.st_uid == geteuid(),
              info.st_mode & 0o022 == 0 || info.st_mode & S_ISVTX != 0 else {
            throw ExportFailure("UNSAFE_PATH", "Output ancestors must have safe ownership and write permissions")
        }
    }
    static func open(_ path: String, create: Bool = false, excluding canonical: SecureDirectory? = nil) throws -> SecureDirectory {
        guard path.hasPrefix("/"), !path.contains("\0") else { throw ExportFailure("UNSAFE_PATH", "Absolute local directory paths are required") }
        let local = path == "/var" || path == "/tmp" || path.hasPrefix("/var/") || path.hasPrefix("/tmp/") ? "/private" + path : path
        let components = local.split(separator: "/").map(String.init)
        guard !components.contains("..") else { throw ExportFailure("UNSAFE_PATH", "Path traversal is forbidden") }
        var current = try SecureDirectory(handle: Descriptor(Darwin.open("/", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)), canonical: canonical)
        for component in components where component != "." { current = try current.descend(component, create: create) }
        if canonical != nil { _ = try current.validatedPath() }
        return current
    }
    private static func validateName(_ name: String) throws {
        guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), !name.contains("\0") else { throw ExportFailure("UNSAFE_PATH", "A single child name is required") }
    }
    private func checkAncestry() throws {
        if let rollbackFailure { throw rollbackFailure }
        try parent?.checkAncestry()
        guard try handle.path() == displayPath else { throw ExportFailure("OUTPUT_DIRECTORY_MOVED", "Output directory moved during export") }
        try Self.validatePermissions(handle.info())
        try handle.validateACL()
    }
    func validatedPath() throws -> String {
        try validating {
            try checkAncestry()
            guard try handle.info().st_uid == geteuid() else { throw ExportFailure("UNSAFE_PATH", "Output directory must belong to the current user") }
            return displayPath
        }
    }
    func finish() throws -> String {
        try validating {
            _ = try validatedPath()
            for item in published { try item.verify(in: descriptor) }
            return try validatedPath()
        }
    }
    /// Integrity checks abort the batch regardless of the underlying error code.
    /// Ordinary rendering failures and no-clobber conflicts never enter here.
    fileprivate func validating<T>(_ operation: () throws -> T) throws -> T {
        if let rollbackFailure { throw rollbackFailure }
        do { return try operation() } catch { throw rollback(error) }
    }
    private func rollback(_ error: Error) -> ExportFailure {
        if let rollbackFailure { return rollbackFailure }
        let failure = (error as? ExportFailure) ?? ExportFailure("WRITE_FAILED", error.localizedDescription)
        let path = (try? handle.path()) ?? displayPath
        var retained: [PublishedFile] = []
        for item in published {
            var info = stat()
            if fstatat(descriptor, item.name, &info, AT_SYMLINK_NOFOLLOW) == 0 {
                // Never unlink a user replacement. Only batch-owned inodes may
                // be cleaned, using the retained directory capability.
                if FileIdentity(info) != item.identity { continue }
                if unlinkat(descriptor, item.name, 0) == 0 { continue }
            } else if errno == ENOENT { continue }
            retained.append(item)
        }
        affectedDestinations = retained.map { "\(path)/\($0.name)" }
        var synced: Int32
        repeat { synced = fsync(descriptor) } while synced != 0 && errno == EINTR
        if synced != 0 {
            // Deleted names are not durably removed when directory fsync
            // fails. Retain their destinations as uncertain, not empty success.
            affectedDestinations = Array(Set(affectedDestinations + published.map { "\(path)/\($0.name)" })).sorted()
        }
        published = retained
        rollbackFailure = retained.isEmpty && synced == 0 ? failure : ExportFailure("ROLLBACK_FAILED", "Export aborted (\(failure.code)); cleanup was incomplete. Inspect the affected destinations.")
        return rollbackFailure!
    }
    func descend(_ name: String, create: Bool = false) throws -> SecureDirectory {
        try Self.validateName(name)
        try validating { try checkAncestry() }
        let flags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
        var child = openat(descriptor, name, flags)
        var created: FileIdentity?
        if child < 0 && errno == ENOENT && create {
            if mkdirat(descriptor, name, 0o700) == 0 { created = try childIdentity(descriptor, name) }
            else if errno != EEXIST { throw ExportFailure("WRITE_FAILED", "Cannot create output directory") }
            child = openat(descriptor, name, flags)
        }
        do {
            let handle = try Descriptor(child)
            if let created {
                guard FileIdentity(try handle.info()) == created else { throw ExportFailure("OUTPUT_SOURCE_CHANGED", "Created output directory changed") }
                try handle.clearInheritedACL()
                try handle.validatePrivate(S_IFDIR, mode: 0o700)
            }
            return try SecureDirectory(handle: handle, canonical: canonical, parent: self)
        } catch {
            if let created, matches(descriptor, name, created) { unlinkat(descriptor, name, AT_REMOVEDIR) }
            throw rollback(error)
        }
    }
    func prepare(_ data: Data, named name: String) throws -> AtomicPublication {
        try Self.validateName(name)
        _ = try validatedPath()
        return try AtomicPublication(directory: self, data: data, destination: name)
    }
    func publish(_ data: Data, named name: String) throws { try prepare(data, named: name).commit() }
    fileprivate func record(_ file: PublishedFile) { published.append(file) }
}

private func removePrivateStaging(_ staging: Descriptor, identity: FileIdentity) {
    // The held directory belongs exclusively to this source. Child unlink never
    // follows a replaced symlink. Resolve its parent from the fd even after a move.
    unlinkat(staging.value, "payload", 0)
    if let path = try? staging.path(), let parent = try? Descriptor(openat(staging.value, "..", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)) {
        let name = URL(fileURLWithPath: path).lastPathComponent
        if matches(parent.value, name, identity) { unlinkat(parent.value, name, AT_REMOVEDIR) }
    }
}

/// Each source is inside a private 0700 directory; both directory and source fds
/// remain open through publication. macOS linkat has no AT_EMPTY_PATH fd source.
final class AtomicPublication {
    private let directory: SecureDirectory
    private let staging: Descriptor
    private let stagingName: String
    private let stagingIdentity: FileIdentity
    private let source: Descriptor
    private let sourceIdentity: FileIdentity
    private let hash: SHA256.Digest
    private let destination: String
    private var cleaned = false
    private var attempted = false

    fileprivate init(directory: SecureDirectory, data: Data, destination: String) throws {
        let stagingName = ".export-\(UUID().uuidString)"
        guard mkdirat(directory.descriptor, stagingName, 0o700) == 0 else { throw ExportFailure("WRITE_FAILED", "Cannot create private export staging") }
        let created = try directory.validating { try childIdentity(directory.descriptor, stagingName) }
        var acquiredStaging: Descriptor?
        let staging: Descriptor, source: Descriptor
        let createdSource: FileIdentity
        do {
            staging = try directory.validating { try Descriptor(openat(directory.descriptor, stagingName, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)) }
            acquiredStaging = staging
            try directory.validating {
                guard FileIdentity(try staging.info()) == created else { throw ExportFailure("OUTPUT_SOURCE_CHANGED", "Created staging directory changed") }
                try staging.clearInheritedACL()
                try staging.validatePrivate(S_IFDIR, mode: 0o700)
            }
            source = try Descriptor(openat(staging.value, "payload", O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600))
            createdSource = try directory.validating {
                try source.clearInheritedACL()
                try source.validatePrivate(S_IFREG, mode: 0o600)
                return FileIdentity(try source.info())
            }
        } catch {
            if let staging = acquiredStaging, let info = try? staging.info(), FileIdentity(info) == created { removePrivateStaging(staging, identity: created) }
            if matches(directory.descriptor, stagingName, created) { unlinkat(directory.descriptor, stagingName, AT_REMOVEDIR) }
            throw error
        }
        self.directory = directory; self.staging = staging; self.stagingName = stagingName; stagingIdentity = created
        self.source = source; sourceIdentity = createdSource; hash = SHA256.hash(data: data); self.destination = destination
        do {
            try data.withUnsafeBytes { buffer in
                var offset = 0
                while offset < buffer.count {
                    let count = Darwin.write(source.value, buffer.baseAddress!.advanced(by: offset), buffer.count - offset)
                    if count < 0 && errno == EINTR { continue }
                    guard count > 0 else { throw ExportFailure("WRITE_FAILED", "Cannot write export file") }
                    offset += count
                }
            }
            guard fsync(source.value) == 0 else { throw ExportFailure("WRITE_FAILED", "Cannot sync export file") }
        } catch { cleanup(); throw error }
    }
    deinit { cleanup() }
    private func cleanup() {
        guard !cleaned else { return }; cleaned = true
        removePrivateStaging(staging, identity: stagingIdentity)
    }
    func commit() throws {
        guard !attempted else { throw ExportFailure("WRITE_FAILED", "Publication already attempted") }; attempted = true
        defer { cleanup() }
        _ = try directory.validatedPath()
        try directory.validating {
            try staging.validatePrivate(S_IFDIR, mode: 0o700)
            guard matches(directory.descriptor, stagingName, stagingIdentity), matches(staging.value, "payload", sourceIdentity),
                  try digest(source) == hash else { throw ExportFailure("OUTPUT_SOURCE_CHANGED", "Publication source identity or content changed") }
        }
        guard linkat(staging.value, "payload", directory.descriptor, destination, 0) == 0 else { throw ExportFailure(errno == EEXIST ? "DESTINATION_EXISTS" : "WRITE_FAILED", "Cannot publish output without overwriting") }
        let item = PublishedFile(name: destination, file: source, identity: sourceIdentity, hash: hash)
        directory.record(item)
        try directory.validating {
            try item.verify(in: directory.descriptor)
            _ = try directory.validatedPath()
            guard fsync(directory.descriptor) == 0 else { throw ExportFailure("WRITE_FAILED", "Cannot sync export directory") }
        }
    }
}
