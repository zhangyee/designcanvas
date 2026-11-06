import { createHash, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { lstat } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { DesignCanvasError } from '@designcanvas/core';
import { BridgeError, filesystemBridge } from './filesystem-bridge.js';

type Bridge = ReturnType<typeof filesystemBridge>;
interface Info { identity: string; mode: number; uid: number; size: number; links: number; modified: string; }
interface Directory { fd: number; identity: string; path: string }
interface Publication { name: string; fd: number; identity: string; hash: string }
interface Pending extends Publication { stage: Directory; sourceName: string; cleaned: boolean; attempted: boolean }
const failure = (code: string, message: string) => new DesignCanvasError(code, message);
const unsafe = () => failure('UNSAFE_PATH', 'Export paths require trusted local ownership, permissions and ACLs');
const changed = () => failure('OUTPUT_SOURCE_CHANGED', 'Export source identity, permissions or contents changed');
function childName(value: string): void { if (!value || value === '.' || value === '..' || value.includes('/') || value.includes('\0')) throw unsafe(); }
function decodeStat(encoded: string): Info {
  const bytes = Buffer.from(encoded, 'base64'); if (bytes.length !== 144) throw unsafe();
  const size = bytes.readBigInt64LE(96); if (size < 0n || size > BigInt(Number.MAX_SAFE_INTEGER)) throw unsafe();
  return { identity: `${bytes.readUInt32LE(0)}:${bytes.readBigUInt64LE(8)}`, mode: bytes.readUInt16LE(4), uid: bytes.readUInt32LE(16), size: Number(size), links: bytes.readUInt16LE(6), modified: bytes.subarray(48, 80).toString('hex') };
}
class DescriptorFilesystem {
  constructor(readonly bridge: Bridge, readonly maximumFileBytes = 256 * 1024 * 1024) {}
  async stat(fd: number) { return decodeStat(await this.bridge.request<string>({ op: 'stat', fd })); }
  async statAt(fd: number, name: string) { childName(name); return decodeStat(await this.bridge.request<string>({ op: 'statat', fd, name })); }
  async matches(fd: number, name: string, identity: string): Promise<boolean> { try { return (await this.statAt(fd, name)).identity === identity; } catch (error) { if (error instanceof BridgeError && error.errno === 2) return false; throw error; } }
  async open(fd: number, name: string, directory = false) { if (name !== '..') childName(name); return this.bridge.request<number>({ op: 'open', fd, name, directory }); }
  async path(fd: number) { try { return await this.bridge.request<string>({ op: 'path', fd }); } catch (error) { if (error instanceof DesignCanvasError && error.code === 'FILESYSTEM_BRIDGE_LOST') throw error; throw failure('OUTPUT_DIRECTORY_MOVED', 'Export directory no longer has its original path'); } }
  async acl(fd: number, clear = false, requireEmpty = false): Promise<void> {
    const entries = await this.bridge.request<{ tag: number; mask: string; principal: { id: string; kind: number } | null }[]>({ op: clear ? 'clearAcl' : 'acl', fd });
    if (!Array.isArray(entries) || (clear || requireEmpty) && entries.length) throw unsafe();
    const readMask = 2n | 8n | 128n | 512n | 2048n | 1048576n;
    for (const entry of entries) {
      if (entry.tag === 2) continue;
      if (entry.tag !== 1 || !/^\d+$/.test(entry.mask)) throw unsafe();
      const mask = BigInt(entry.mask); if (mask > 0xffffffffffffffffn) throw unsafe();
      if ((mask & ~readMask) !== 0n && (!entry.principal || entry.principal.kind !== 0 || !['0', String(process.geteuid?.())].includes(entry.principal.id))) throw unsafe();
    }
  }
  async directory(fd: number): Promise<Info> {
    const info = await this.stat(fd);
    if ((info.mode & 0xf000) !== 0x4000 || ![0, process.geteuid?.()].includes(info.uid) || (info.mode & 0o022) !== 0 && (info.mode & 0o1000) === 0) throw unsafe();
    await this.acl(fd); return info;
  }
  async private(fd: number, directory: boolean): Promise<Info> {
    const info = await this.stat(fd);
    if ((info.mode & 0xf000) !== (directory ? 0x4000 : 0x8000) || info.uid !== process.geteuid?.() || (info.mode & 0o777) !== (directory ? 0o700 : 0o600)) throw changed();
    await this.acl(fd); return info;
  }
  async release(fd: number) { await this.bridge.request({ op: 'release', fd }); }
  async check(records: Directory[]): Promise<void> {
    for (const record of records) { if (await this.path(record.fd) !== record.path) throw failure('OUTPUT_DIRECTORY_MOVED', 'Export directory moved during publication'); await this.directory(record.fd); }
  }
  async walk(path: string, create: boolean, excluded?: string): Promise<Directory[]> {
    if (!isAbsolute(path) || path.includes('\0') || path.split('/').includes('..')) throw unsafe();
    const normalized = path === '/tmp' || path === '/var' || path.startsWith('/tmp/') || path.startsWith('/var/') ? '/private' + path : path;
    const records: Directory[] = [];
    const enter = async (fd: number) => {
      const info = await this.directory(fd); if (info.identity === excluded) throw unsafe();
      records.push({ fd, identity: info.identity, path: await this.path(fd) });
    };
    await enter(await this.bridge.request<number>({ op: 'root' }));
    for (const name of normalized.split('/').filter(name => name && name !== '.')) {
      const parent = records.at(-1)!; await this.check(records); let fd: number; let created: string | undefined;
      try { fd = await this.open(parent.fd, name, true); }
      catch (error) {
        if (!(error instanceof BridgeError) || error.errno !== 2 || !create) throw unsafe();
        try { await this.bridge.request({ op: 'mkdir', fd: parent.fd, name }); created = (await this.statAt(parent.fd, name)).identity; }
        catch (error) { if (!(error instanceof BridgeError) || error.errno !== 17) throw unsafe(); }
        fd = await this.open(parent.fd, name, true);
      }
      if (created) { if ((await this.stat(fd)).identity !== created) throw changed(); await this.acl(fd, true); await this.private(fd, true); }
      await enter(fd);
    }
    return records;
  }
  async digest(fd: number): Promise<string> {
    const info = await this.private(fd, false); if (info.size > this.maximumFileBytes) throw changed();
    const hash = createHash('sha256'); let offset = 0;
    while (offset < info.size) {
      const data = await this.bridge.request<string>({ op: 'read', fd, offset, size: Math.min(65536, info.size - offset) });
      const bytes = Buffer.from(data, 'base64'); if (!bytes.length || bytes.length > info.size - offset) throw changed(); hash.update(bytes); offset += bytes.length;
    }
    if ((await this.stat(fd)).size !== info.size) throw changed(); return hash.digest('hex');
  }
}

class Publisher {
  readonly path: string;
  private readonly published: Publication[] = [];
  private readonly pending = new Set<Pending>();
  private readonly uncertain = new Set<string>();
  private terminal?: DesignCanvasError;
  private closed = false;
  constructor(private readonly fs: DescriptorFilesystem, private readonly records: Directory[]) { this.path = records.at(-1)!.path; }
  private get directory() { return this.records.at(-1)!; }
  private async rollback(error: unknown): Promise<DesignCanvasError> {
    if (this.terminal) return this.terminal;
    const original = error instanceof DesignCanvasError ? error : unsafe();
    let path = this.path; try { path = await this.fs.path(this.directory.fd); } catch { /* Preserve uncertainty at the original display path. */ }
    const affected = new Set<string>([...this.uncertain].map(name => join(path, name)));
    for (const item of this.published) {
      try {
        const current = await this.fs.statAt(this.directory.fd, item.name);
        if (current.identity === item.identity) await this.fs.bridge.request({ op: 'unlink', fd: this.directory.fd, name: item.name });
      } catch (error) { if (!(error instanceof BridgeError) || error.errno !== 2) affected.add(join(path, item.name)); }
    }
    try { await this.fs.bridge.request({ op: 'sync', fd: this.directory.fd }); }
    catch { for (const item of this.published) affected.add(join(path, item.name)); }
    const lost = original.code === 'FILESYSTEM_BRIDGE_LOST';
    const incomplete = affected.size > 0 || lost;
    this.terminal = new DesignCanvasError(incomplete ? 'ROLLBACK_FAILED' : original.code, incomplete ? 'Export aborted; output cleanup could not be fully verified' : original.message, { details: { aborted: true, rolledBack: !incomplete, affectedDestinations: [...affected].sort() } });
    return this.terminal;
  }
  private async retainedStageFailure(name: string, cause: unknown, stage?: Directory): Promise<DesignCanvasError> {
    const aborted = await this.rollback(cause);
    const outcome = aborted.details as { affectedDestinations: string[] };
    let path = this.path; try { path = await this.fs.path(this.directory.fd); } catch { /* Report the last known location as uncertain. */ }
    let retained = join(path, name);
    if (stage) { retained = stage.path; try { retained = stage.path = await this.fs.path(stage.fd); } catch { /* Preserve the last known held stage path. */ } }
    this.terminal = new DesignCanvasError('ROLLBACK_FAILED', 'Export aborted; private staging cleanup could not be verified', { details: {
      aborted: true, rolledBack: false, affectedDestinations: [...new Set([...outcome.affectedDestinations, retained])].sort(),
    } });
    return this.terminal;
  }
  private async guarding<T>(operation: () => Promise<T>): Promise<T> {
    if (this.terminal) throw this.terminal;
    try { return await operation(); } catch (error) { throw await this.rollback(error); }
  }
  private async check(): Promise<void> {
    await this.guarding(async () => { await this.fs.check(this.records); if ((await this.fs.stat(this.directory.fd)).uid !== process.geteuid?.()) throw unsafe(); });
  }
  private async cleanup(item: Pending): Promise<void> {
    if (item.cleaned) return;
    const path = item.stage.path = await this.fs.path(item.stage.fd);
    try { await this.fs.bridge.request({ op: 'unlink', fd: item.stage.fd, name: item.sourceName }); }
    catch (error) { if (!(error instanceof BridgeError) || error.errno !== 2) throw error; }
    {
      // Use a retained parent capability even after the owned stage moved.
      const parent = await this.fs.bridge.request<number>({ op: 'openParent', fd: item.stage.fd });
      try {
        if (!await this.fs.matches(parent, basename(path), item.stage.identity)) throw changed();
        await this.fs.bridge.request({ op: 'unlink', fd: parent, name: basename(path), directory: true });
      }
      finally { await this.fs.release(parent); }
    }
    item.cleaned = true; this.pending.delete(item);
  }
  async prepare(name: string, bytes: Buffer): Promise<{ commit(): Promise<void> }> {
    childName(name); if (bytes.length > this.fs.maximumFileBytes) throw failure('EXPORT_TOO_LARGE', 'Export source exceeds its bounded byte budget');
    await this.check(); const stageName = `.export-${randomUUID()}`;
    let createdIdentity: string | undefined; let stage: Directory | undefined; let source: { fd: number; name: string } | undefined; let item: Pending | undefined;
    try {
      await this.fs.bridge.request({ op: 'mkdir', fd: this.directory.fd, name: stageName });
      const identity = createdIdentity = await this.guarding(async () => (await this.fs.statAt(this.directory.fd, stageName)).identity);
      const fd = await this.guarding(() => this.fs.open(this.directory.fd, stageName, true));
      stage = { fd, identity, path: join(this.path, stageName) };
      await this.guarding(async () => { if ((await this.fs.stat(fd)).identity !== identity) throw changed(); await this.fs.acl(fd, true); await this.fs.private(fd, true); });
      source = await this.fs.bridge.request<{ fd: number; name: string }>({ op: 'temporary', fd });
      const sourceInfo = await this.guarding(async () => { await this.fs.acl(source!.fd, true); return this.fs.private(source!.fd, false); });
      item = { name, fd: source.fd, identity: sourceInfo.identity, hash: createHash('sha256').update(bytes).digest('hex'), stage, sourceName: source.name, cleaned: false, attempted: false };
      this.pending.add(item);
      for (let offset = 0; offset < bytes.length; offset += 65536) await this.fs.bridge.request({ op: 'write', fd: source.fd, data: bytes.subarray(offset, offset + 65536).toString('base64') });
      await this.fs.bridge.request({ op: 'sync', fd: source.fd });
      const prepared = item;
      return { commit: () => this.commit(prepared) };
    } catch (error) {
      // The recorded name/identity outlives a failed open. Never remove a
      // replacement, and never downgrade an unverified cleanup to ordinary I/O.
      try {
        if (item) await this.cleanup(item);
        else if (createdIdentity) {
          if (stage && source) await this.fs.bridge.request({ op: 'unlink', fd: stage.fd, name: source.name });
          if (await this.fs.matches(this.directory.fd, stageName, createdIdentity)) await this.fs.bridge.request({ op: 'unlink', fd: this.directory.fd, name: stageName, directory: true });
        }
      } catch { throw await this.retainedStageFailure(stageName, error, stage); }
      if (error instanceof DesignCanvasError && error.code === 'FILESYSTEM_BRIDGE_LOST') throw await this.rollback(error);
      throw error instanceof DesignCanvasError ? error : failure('WRITE_FAILED', 'Could not prepare a private export file');
    }
  }
  private async commit(item: Pending): Promise<void> {
    if (item.attempted) throw failure('WRITE_FAILED', 'Export publication was already attempted'); item.attempted = true;
    let primary: unknown;
    try {
      await this.check();
      await this.guarding(async () => {
        await this.fs.private(item.stage.fd, true);
        if (!await this.fs.matches(this.directory.fd, basename(item.stage.path), item.stage.identity) || !await this.fs.matches(item.stage.fd, item.sourceName, item.identity) || await this.fs.digest(item.fd) !== item.hash) throw changed();
      });
      this.uncertain.add(item.name);
      try { await this.fs.bridge.request({ op: 'link', fd: item.stage.fd, name: item.sourceName, destinationFd: this.directory.fd, destination: item.name }); }
      catch (error) { if (error instanceof BridgeError) { this.uncertain.delete(item.name); throw failure(error.errno === 17 ? 'DESTINATION_EXISTS' : 'WRITE_FAILED', 'Cannot publish export without overwriting'); } throw await this.rollback(error); }
      this.uncertain.delete(item.name); this.published.push(item);
      await this.guarding(async () => { await this.verify(item); await this.fs.check(this.records); await this.fs.bridge.request({ op: 'sync', fd: this.directory.fd }); });
    } catch (error) { primary = error; throw error; }
    finally { try { await this.cleanup(item); } catch (error) { throw await this.retainedStageFailure(basename(item.stage.path), primary ?? error, item.stage); } }
  }
  async publish(name: string, bytes: Buffer): Promise<void> { await (await this.prepare(name, bytes)).commit(); }
  /** Abort an artifact batch through the same retained identities as security failures. */
  async abort(error: DesignCanvasError): Promise<DesignCanvasError> { return this.rollback(error); }
  private async verify(item: Publication): Promise<void> {
    if (!await this.fs.matches(this.directory.fd, item.name, item.identity)) throw changed();
    const current = await this.fs.open(this.directory.fd, item.name);
    try { if ((await this.fs.stat(current)).identity !== item.identity || await this.fs.digest(current) !== item.hash) throw changed(); }
    finally { await this.fs.release(current); }
  }
  async finish(): Promise<void> { await this.check(); await this.guarding(async () => { for (const item of this.published) await this.verify(item); await this.fs.check(this.records); }); }
  async close(): Promise<void> {
    if (this.closed) return; this.closed = true;
    try { for (const item of this.pending) { try { await this.cleanup(item); } catch { /* Never claim cleanup success after the descriptor owner is lost. */ } } }
    finally { await this.fs.bridge.close(); }
  }
}
export async function openPublisher(input: { canonicalRoot: string; outputDirectory: string; maximumFileBytes?: number }): Promise<Publisher> {
  if (input.maximumFileBytes !== undefined && (!Number.isSafeInteger(input.maximumFileBytes) || input.maximumFileBytes < 1)) throw failure('INVALID_INPUT', 'Invalid export byte policy');
  const bridge = filesystemBridge(); const fs = new DescriptorFilesystem(bridge, input.maximumFileBytes);
  try {
    // Verify the audited stat layout against Node before accepting any mutation.
    const root = await bridge.request<number>({ op: 'root' }); const actual = await fs.stat(root); const expected = await lstat('/', { bigint: true });
    if (actual.identity !== `${expected.dev}:${expected.ino}` || actual.uid !== Number(expected.uid) || actual.mode !== Number(expected.mode)) throw failure('UNSUPPORTED_PLATFORM', 'System filesystem ABI does not match the supported macOS layout');
    const canonical = (await fs.walk(input.canonicalRoot, false)).at(-1)!;
    const records = await fs.walk(input.outputDirectory, true, canonical.identity);
    const publisher = new Publisher(fs, records); await publisher.finish(); return publisher;
  } catch (error) { await bridge.close(); throw error instanceof DesignCanvasError ? error : unsafe(); }
}

/** These helpers operate only on freshly created/identity-proven export staging.
 * Existing user directories are inspected, never stripped of their ACLs. */
export async function createPrivateExportDirectory(parent: string): Promise<{ root: string; identity: string }> {
  const bridge = filesystemBridge(); const fs = new DescriptorFilesystem(bridge);
  try {
    const records = await fs.walk(parent, false); const directory = records.at(-1)!; await fs.check(records);
    const name = `.designcanvas-export-${randomUUID()}`; await bridge.request({ op: 'mkdir', fd: directory.fd, name });
    const created = await fs.statAt(directory.fd, name); const fd = await fs.open(directory.fd, name, true);
    if ((await fs.stat(fd)).identity !== created.identity) throw changed(); await fs.acl(fd, true); await fs.private(fd, true);
    return { root: await fs.path(fd), identity: created.identity };
  } finally { await bridge.close(); }
}
export async function inspectPrivateExportDirectory(root: string, names: string[] = []): Promise<{ identity: string; files: Record<string, string> }> {
  const bridge = filesystemBridge(); const fs = new DescriptorFilesystem(bridge);
  try {
    const records = await fs.walk(root, false); const directory = records.at(-1)!; await fs.private(directory.fd, true); await fs.acl(directory.fd, false, true);
    const files: Record<string, string> = {};
    for (const name of names) { const fd = await fs.open(directory.fd, name); const info = await fs.private(fd, false); await fs.acl(fd, false, true); files[name] = info.identity; }
    await fs.check(records); return { identity: directory.identity, files };
  } catch (error) { throw error instanceof DesignCanvasError ? error : unsafe(); }
  finally { await bridge.close(); }
}
export async function removeOwnedExportDirectory(root: string, identity: string, names: string[]): Promise<boolean> {
  if (!/^\.designcanvas-export-[a-f0-9-]{36}$/.test(basename(root))) return false;
  const bridge = filesystemBridge(); const fs = new DescriptorFilesystem(bridge);
  try {
    const records = await fs.walk(root, false); const directory = records.at(-1)!; const parent = records.at(-2);
    if (!parent || directory.identity !== identity) return false; await fs.private(directory.fd, true); await fs.acl(directory.fd, false, true);
    const files: { name: string; fd: number; identity: string }[] = [];
    for (const name of names) { const fd = await fs.open(directory.fd, name); const info = await fs.private(fd, false); await fs.acl(fd, false, true); files.push({ name, fd, identity: info.identity }); }
    await fs.check(records);
    for (const file of files) { if (!await fs.matches(directory.fd, file.name, file.identity)) return false; await bridge.request({ op: 'unlink', fd: directory.fd, name: file.name }); }
    if (!await fs.matches(parent.fd, basename(root), identity)) return false;
    await bridge.request({ op: 'unlink', fd: parent.fd, name: basename(root), directory: true }); await bridge.request({ op: 'sync', fd: parent.fd }); return true;
  } catch { return false; }
  finally { await bridge.close(); }
}

/** Publish a complete owned directory through retained parent descriptors. The
 * Darwin exclusive rename refuses even empty replacement directories. */
export async function publishOwnedDirectory(parent: string, source: string, destination: string, identity: string): Promise<void> {
  childName(source); childName(destination);
  const bridge = filesystemBridge(); const fs = new DescriptorFilesystem(bridge);
  try {
    const records = await fs.walk(parent, false); const directory = records.at(-1)!;
    await fs.private(directory.fd, true);
    const stage = await fs.open(directory.fd, source, true);
    if ((await fs.private(stage, true)).identity !== identity || !await fs.matches(directory.fd, source, identity)) throw changed();
    await fs.check(records);
    await bridge.request({ op: 'renameExclusive', fd: directory.fd, name: source, destinationFd: directory.fd, destination });
    if (!await fs.matches(directory.fd, destination, identity)) throw changed();
    await bridge.request({ op: 'sync', fd: directory.fd }); await fs.check(records);
  } finally { await bridge.close(); }
}

/** Managed entries may live in ordinary user-owned 0755 parents. Retain the
 * trusted ancestry and inspect its ACLs; never chmod/clear an existing parent. */
export async function openOwnedEntryMover(parent: string) {
  const bridge = filesystemBridge(); const fs = new DescriptorFilesystem(bridge);
  try {
    const records = await fs.walk(parent, false); const directory = records.at(-1)!;
    if ((await fs.stat(directory.fd)).uid !== process.geteuid?.()) throw unsafe();
    return {
      async move(source: string, destination: string, identity: string, isDirectory: boolean) {
        childName(source); childName(destination); await fs.check(records);
        const handle = await fs.open(directory.fd, source, isDirectory);
        try {
          const info = await fs.stat(handle);
          if (info.identity !== identity || info.uid !== process.geteuid?.() || (info.mode & 0xf000) !== (isDirectory ? 0x4000 : 0x8000) || (info.mode & 0o022) !== 0 || !await fs.matches(directory.fd, source, identity)) throw changed();
          await fs.acl(handle);
          await bridge.request({ op: 'renameExclusive', fd: directory.fd, name: source, destinationFd: directory.fd, destination, sourceFd: handle, parentPath: directory.path });
          if (!await fs.matches(directory.fd, destination, identity)) throw changed();
          await bridge.request({ op: 'sync', fd: directory.fd }); await fs.check(records);
        } finally { await fs.release(handle); }
      },
      close: () => bridge.close(),
    };
  } catch (error) { await bridge.close(); throw error; }
}

/** Orca owns these files and their expiry/cleanup. Never unlink them or accept
 * arbitrary paths from a subprocess response. Reads use retained nofollow FDs. */
export async function readOrcaScreenshot(path: unknown, expiresAt: unknown): Promise<Buffer> {
  const invalid = () => failure('INVALID_SCREENSHOT', 'Orca returned an unsafe or expired screenshot file');
  const root = join(tmpdir(), 'orca-browser-screenshots');
  if (typeof path !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}-screenshot\.png$/i.test(basename(path)) || path !== join(root, basename(path)) || typeof expiresAt !== 'string') throw invalid();
  const expiry = Date.parse(expiresAt);
  const live = () => { if (!Number.isFinite(expiry) || expiry <= Date.now() || expiry > Date.now() + 24 * 60 * 60 * 1000) throw invalid(); };
  live();
  const bridge = filesystemBridge(); const fs = new DescriptorFilesystem(bridge);
  try {
    const records = await fs.walk(root, false); const directory = records.at(-1)!;
    await fs.private(directory.fd, true); await fs.acl(directory.fd, false, true);
    const name = basename(path); const named = await fs.statAt(directory.fd, name);
    const fd = await fs.open(directory.fd, name); const before = await fs.private(fd, false); await fs.acl(fd, false, true);
    if (before.identity !== named.identity || before.links !== 1 || before.size < 45 || before.size > 192 * 1024 * 1024) throw invalid();
    const bytes = Buffer.alloc(before.size); let offset = 0;
    while (offset < bytes.length) {
      live(); const part = Buffer.from(await bridge.request<string>({ op: 'read', fd, offset, size: Math.min(65536, bytes.length - offset) }), 'base64');
      if (!part.length || part.length > bytes.length - offset) throw invalid(); part.copy(bytes, offset); offset += part.length;
    }
    const after = await fs.private(fd, false); const current = await fs.statAt(directory.fd, name);
    if (after.identity !== before.identity || after.modified !== before.modified || after.size !== before.size || after.links !== 1 || current.identity !== before.identity || current.modified !== before.modified || current.size !== before.size || current.links !== 1) throw invalid();
    await fs.acl(fd, false, true); await fs.private(directory.fd, true); await fs.acl(directory.fd, false, true); await fs.check(records); live();
    return bytes;
  } catch { throw invalid(); }
  finally { await bridge.close(); }
}
