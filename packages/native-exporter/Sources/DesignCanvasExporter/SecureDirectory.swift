import Foundation
import Darwin
import CryptoKit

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
}
private func matches(_ parent: Int32, _ name: String, _ identity: FileIdentity) -> Bool {
    var info = stat()
    return fstatat(parent, name, &info, AT_SYMLINK_NOFOLLOW) == 0 && FileIdentity(info) == identity
}
private func digest(_ file: Descriptor) throws -> SHA256.Digest {
    let info = try file.info()
    guard info.st_mode & S_IFMT == S_IFREG, info.st_uid == geteuid() else { throw ExportFailure("OUTPUT_SOURCE_CHANGED", "Publication source is not an owned regular file") }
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

    private init(descriptor: Int32, canonical: SecureDirectory?, parent: SecureDirectory? = nil) throws {
        let handle = try Descriptor(descriptor), info = try handle.info()
        let identity = FileIdentity(info)
        guard identity != canonical?.identity else { throw ExportFailure("UNSAFE_PATH", "Export destination enters canonical storage") }
        try Self.validatePermissions(info)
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
        var current = try SecureDirectory(descriptor: Darwin.open("/", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC), canonical: canonical)
        for component in components where component != "." { current = try current.descend(component, create: create) }
        if canonical != nil { _ = try current.validatedPath() }
        return current
    }
    private static func validateName(_ name: String) throws {
        guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), !name.contains("\0") else { throw ExportFailure("UNSAFE_PATH", "A single child name is required") }
    }
    private func checkAncestry() throws {
        try parent?.checkAncestry()
        guard try handle.path() == displayPath else { throw ExportFailure("OUTPUT_DIRECTORY_MOVED", "Output directory moved during export") }
        try Self.validatePermissions(handle.info())
    }
    func validatedPath() throws -> String {
        do {
            try checkAncestry()
            guard try handle.info().st_uid == geteuid() else { throw ExportFailure("UNSAFE_PATH", "Output directory must belong to the current user") }
            return displayPath
        } catch { rollback(); throw error }
    }
    func finish() throws -> String {
        do {
            _ = try validatedPath()
            for item in published { try item.verify(in: descriptor) }
            return try validatedPath()
        } catch { rollback(); throw error }
    }
    func rollback() {
        for item in published where matches(descriptor, item.name, item.identity) { unlinkat(descriptor, item.name, 0) }
        published.removeAll()
        _ = fsync(descriptor)
    }
    func descend(_ name: String, create: Bool = false) throws -> SecureDirectory {
        try Self.validateName(name)
        try checkAncestry()
        let flags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
        var child = openat(descriptor, name, flags)
        if child < 0 && errno == ENOENT && create {
            guard mkdirat(descriptor, name, 0o700) == 0 || errno == EEXIST else { throw ExportFailure("WRITE_FAILED", "Cannot create output directory") }
            child = openat(descriptor, name, flags)
        }
        return try SecureDirectory(descriptor: child, canonical: canonical, parent: self)
    }
    func prepare(_ data: Data, named name: String) throws -> AtomicPublication {
        try Self.validateName(name)
        _ = try validatedPath()
        return try AtomicPublication(directory: self, data: data, destination: name)
    }
    func publish(_ data: Data, named name: String) throws { try prepare(data, named: name).commit() }
    fileprivate func record(_ file: PublishedFile) { published.append(file) }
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
        let staging = try Descriptor(openat(directory.descriptor, stagingName, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC))
        let info = try staging.info()
        guard info.st_uid == geteuid(), info.st_mode & 0o777 == 0o700 else { throw ExportFailure("OUTPUT_SOURCE_CHANGED", "Staging must be private") }
        let source: Descriptor
        do { source = try Descriptor(openat(staging.value, "payload", O_RDWR | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)) }
        catch { unlinkat(directory.descriptor, stagingName, AT_REMOVEDIR); throw error }
        self.directory = directory; self.staging = staging; self.stagingName = stagingName; stagingIdentity = FileIdentity(info)
        self.source = source; sourceIdentity = FileIdentity(try source.info()); hash = SHA256.hash(data: data); self.destination = destination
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
        // The staging directory was created exclusively for this source. Unlinking
        // its child never follows an injected symlink and cannot touch its target.
        unlinkat(staging.value, "payload", 0)
        if let path = try? staging.path(), let parent = try? Descriptor(openat(staging.value, "..", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)) {
            let name = URL(fileURLWithPath: path).lastPathComponent
            if matches(parent.value, name, stagingIdentity) { unlinkat(parent.value, name, AT_REMOVEDIR) }
        }
    }
    func commit() throws {
        guard !attempted else { throw ExportFailure("WRITE_FAILED", "Publication already attempted") }; attempted = true
        defer { cleanup() }
        do {
            _ = try directory.validatedPath()
            guard matches(directory.descriptor, stagingName, stagingIdentity), matches(staging.value, "payload", sourceIdentity),
                  try digest(source) == hash else { throw ExportFailure("OUTPUT_SOURCE_CHANGED", "Publication source identity or content changed") }
            guard linkat(staging.value, "payload", directory.descriptor, destination, 0) == 0 else { throw ExportFailure(errno == EEXIST ? "DESTINATION_EXISTS" : "WRITE_FAILED", "Cannot publish output without overwriting") }
            let item = PublishedFile(name: destination, file: source, identity: sourceIdentity, hash: hash)
            directory.record(item)
            try item.verify(in: directory.descriptor)
            _ = try directory.validatedPath()
            guard fsync(directory.descriptor) == 0 else { throw ExportFailure("WRITE_FAILED", "Cannot sync export directory") }
        } catch {
            if let failure = error as? ExportFailure, ["OUTPUT_DIRECTORY_MOVED", "OUTPUT_SOURCE_CHANGED"].contains(failure.code) { directory.rollback() }
            throw error
        }
    }
}
