import Foundation
import Darwin

private struct DirectoryIdentity: Equatable {
    let device: dev_t
    let inode: ino_t
}

/// A directory capability: every lookup or mutation stays relative to an opened fd.
/// displayPath is only for reporting; it is never used to publish or create children.
final class SecureDirectory {
    fileprivate let descriptor: Int32
    let displayPath: String
    private let identity: DirectoryIdentity
    private let canonical: SecureDirectory?

    private init(descriptor: Int32, displayPath: String, canonical: SecureDirectory?) throws {
        var info = stat()
        guard fstat(descriptor, &info) == 0 else { Darwin.close(descriptor); throw ExportFailure("UNSAFE_PATH", "Cannot inspect directory descriptor") }
        let identity = DirectoryIdentity(device: info.st_dev, inode: info.st_ino)
        guard identity != canonical?.identity else { Darwin.close(descriptor); throw ExportFailure("UNSAFE_PATH", "Export destination enters canonical storage") }
        self.descriptor = descriptor; self.displayPath = displayPath; self.identity = identity; self.canonical = canonical
    }
    deinit { Darwin.close(descriptor) }

    static func open(_ path: String, create: Bool = false, excluding canonical: SecureDirectory? = nil) throws -> SecureDirectory {
        guard path.hasPrefix("/"), !path.contains("\0") else { throw ExportFailure("UNSAFE_PATH", "Absolute local directory paths are required") }
        // Fixed macOS aliases only. User-controlled symlinks never participate in walking.
        let local = path == "/var" || path == "/tmp" || path.hasPrefix("/var/") || path.hasPrefix("/tmp/") ? "/private" + path : path
        let components = local.split(separator: "/").map(String.init)
        guard !components.contains("..") else { throw ExportFailure("UNSAFE_PATH", "Path traversal is forbidden") }
        let root = Darwin.open("/", O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        guard root >= 0 else { throw ExportFailure("UNSAFE_PATH", "Cannot open filesystem root") }
        var current = try SecureDirectory(descriptor: root, displayPath: "/", canonical: canonical)
        for component in components where component != "." { current = try current.descend(component, create: create) }
        return current
    }

    private static func validateName(_ name: String) throws {
        guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), !name.contains("\0") else { throw ExportFailure("UNSAFE_PATH", "A single child name is required") }
    }
    func descend(_ name: String, create: Bool = false) throws -> SecureDirectory {
        try Self.validateName(name)
        let flags = O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC
        var child = openat(descriptor, name, flags)
        if child < 0 && errno == ENOENT && create {
            // The parent fd remains anchored if its name or ancestors are exchanged.
            guard mkdirat(descriptor, name, 0o700) == 0 || errno == EEXIST else { throw ExportFailure("WRITE_FAILED", "Cannot create output directory") }
            child = openat(descriptor, name, flags)
        }
        guard child >= 0 else { throw ExportFailure("UNSAFE_PATH", "Output components must be real directories, not symlinks") }
        return try SecureDirectory(descriptor: child, displayPath: displayPath == "/" ? "/\(name)" : "\(displayPath)/\(name)", canonical: canonical)
    }

    func prepare(_ data: Data, named name: String) throws -> AtomicPublication {
        try Self.validateName(name)
        let temporary = ".export-\(UUID().uuidString)"
        let file = openat(descriptor, temporary, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard file >= 0 else { throw ExportFailure("WRITE_FAILED", "Cannot create temporary export file") }
        defer { Darwin.close(file) }
        let pending = AtomicPublication(directory: self, temporary: temporary, destination: name)
        try data.withUnsafeBytes { buffer in
            var offset = 0
            while offset < buffer.count {
                let count = Darwin.write(file, buffer.baseAddress!.advanced(by: offset), buffer.count - offset)
                if count < 0 && errno == EINTR { continue }
                guard count > 0 else { throw ExportFailure("WRITE_FAILED", "Cannot write export file") }
                offset += count
            }
        }
        guard fsync(file) == 0 else { throw ExportFailure("WRITE_FAILED", "Cannot sync export file") }
        return pending
    }
    func publish(_ data: Data, named name: String) throws { try prepare(data, named: name).commit() }
}

/// Split preparation/publication is also used by the production writer, allowing
/// callers to retain the same directory capability throughout an atomic publish.
final class AtomicPublication {
    private let directory: SecureDirectory
    private var temporary: String?
    private let destination: String
    fileprivate init(directory: SecureDirectory, temporary: String, destination: String) {
        self.directory = directory; self.temporary = temporary; self.destination = destination
    }
    deinit { if let temporary { unlinkat(directory.descriptor, temporary, 0) } }
    func commit() throws {
        guard let temporary else { throw ExportFailure("WRITE_FAILED", "Publication already committed") }
        guard linkat(directory.descriptor, temporary, directory.descriptor, destination, 0) == 0 else { throw ExportFailure(errno == EEXIST ? "DESTINATION_EXISTS" : "WRITE_FAILED", "Cannot publish output without overwriting") }
        guard unlinkat(directory.descriptor, temporary, 0) == 0 else { throw ExportFailure("WRITE_FAILED", "Cannot remove temporary export name") }
        self.temporary = nil
        guard fsync(directory.descriptor) == 0 else { throw ExportFailure("WRITE_FAILED", "Cannot sync export directory") }
    }
}
