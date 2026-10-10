import { createHash, randomUUID } from 'node:crypto';
import { constants, closeSync, fsyncSync, fstatSync, mkdirSync, openSync, writeFileSync, writeSync } from 'node:fs';
import { lstat, readdir, rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';
import { DesignCanvasError } from './errors.js';
import { assertSafePath, isFsError, readPrivateFile } from './paths.js';
import type { ProjectContext } from './project.js';
import { readProcessIdentities, validProcessIdentity } from './process-identity.js';
import type { ProcessIdentity } from './process-identity.js';
import { withTaskLock } from './lock.js';
import { ASSET_QUOTA_BYTES, MAX_BASE64_CHUNK_BYTES } from './input-limits.js';

export interface PreparedAsset { readonly prepared: true }
interface StoredInput { projectRoot: string; directory: string; file: string; object: string; byteLength: number; device: number; inode: number; dispose: () => Promise<void> }
const prepared = new WeakMap<object, StoredInput>();
const stagingLock = 'dc000000-0000-4000-8000-000000000012';
const invalid = () => new DesignCanvasError('INVALID_ASSET_ENCODING', 'Use canonical padded base64 strings or a flat array of base64 chunks');

/** Linear validation, including unused padding bits; do not decode before the bounds check. */
export function decodedBase64Length(data: string): number {
  if (!data.length || data.length % 4 !== 0 || data.length > MAX_BASE64_CHUNK_BYTES) throw invalid();
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  const end = data.length - padding;
  const sextet = (code: number): number => code >= 65 && code <= 90 ? code - 65 : code >= 97 && code <= 122 ? code - 71 : code >= 48 && code <= 57 ? code + 4 : code === 43 ? 62 : code === 47 ? 63 : -1;
  for (let index = 0; index < end; index++) if (sextet(data.charCodeAt(index)) < 0) throw invalid();
  if ((padding === 2 && (sextet(data.charCodeAt(end - 1)) & 15) !== 0) || (padding === 1 && (sextet(data.charCodeAt(end - 1)) & 3) !== 0)) throw invalid();
  return data.length / 4 * 3 - padding;
}
export function isPreparedAsset(value: unknown): value is PreparedAsset { return value !== null && typeof value === 'object' && prepared.has(value); }
export function preparedAssetInfo(value: PreparedAsset, project: ProjectContext): Readonly<StoredInput> {
  const info = prepared.get(value);
  if (!info || info.projectRoot !== project.root) throw new DesignCanvasError('INVALID_ASSET_HANDLE', 'Asset input must be prepared by this project process');
  return info;
}

/** Remove only private, owned staging trees whose process incarnation is proven gone. */
export async function cleanupAssetInputs(project: ProjectContext): Promise<void> {
  await withTaskLock(project, stagingLock, async () => {
    let names: string[];
    try { names = await readdir(assertSafePath(project, project.dataRoot)); } catch (error) { if (isFsError(error, 'ENOENT')) return; throw error; }
    for (const name of names) {
      if (!/^\.asset-import-[a-f0-9-]{36}$/.test(name)) continue;
      const directory = assertSafePath(project, join(project.dataRoot, name)); const stat = await lstat(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o700) throw new DesignCanvasError('UNSAFE_IMPORT_STAGING', 'Import staging requires private owned storage');
      const entries = await readdir(directory);
      if (!entries.length) { await rmdir(directory); continue; }
      if (entries.some(entry => !['owner.json', 'asset.bin'].includes(entry))) continue; // Unknown files are never ours to remove.
      let owner: { pid: number; identity: ProcessIdentity };
      try {
        const bytes = await readPrivateFile(project, join(directory, 'owner.json')); if (bytes.length > 4096) continue;
        owner = JSON.parse(bytes.toString()) as typeof owner;
        if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0 || !validProcessIdentity(owner.identity)) continue;
      } catch { continue; } // Torn/unowned evidence is preserved, never interpreted as permission to delete.
      let live = true;
      try { process.kill(owner.pid, 0); } catch (error) { if (isFsError(error, 'ESRCH')) live = false; else continue; }
      if (live) {
        const identity = (await readProcessIdentities([owner.pid])).get(owner.pid);
        if (!identity || (identity.bootId === owner.identity.bootId && identity.startedAt === owner.identity.startedAt)) continue;
      }
      for (const entry of entries) { const file = await lstat(assertSafePath(project, join(directory, entry))); if (!file.isFile() || file.uid !== process.getuid?.() || file.isSymbolicLink() || (file.mode & 0o777) !== 0o600) throw new DesignCanvasError('UNSAFE_IMPORT_STAGING', 'Import staging file is not private'); }
      await rm(directory, { recursive: true });
    }
  });
}

export interface AssetSink { append(data: string): void; finish(): PreparedAsset; dispose(): Promise<void> }
export async function assetSinkFactory(project: ProjectContext): Promise<() => AssetSink> {
  await cleanupAssetInputs(project);
  const identity = (await readProcessIdentities([process.pid])).get(process.pid);
  if (!identity) throw new DesignCanvasError('IMPORT_IDENTITY_UNAVAILABLE', 'Cannot establish a safe import staging lease');
  let decodedTotal = 0;
  return () => {
    const directory = assertSafePath(project, join(project.dataRoot, '.asset-import-' + randomUUID()));
    mkdirSync(directory, { mode: 0o700 });
    const owner = openSync(assertSafePath(project, join(directory, 'owner.json')), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { writeFileSync(owner, JSON.stringify({ pid: process.pid, identity })); fsyncSync(owner); } finally { closeSync(owner); }
    const path = assertSafePath(project, join(directory, 'asset.bin'));
    const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    const hash = createHash('sha256'); let size = 0; let closed = false; let handle: PreparedAsset | undefined;
    const dispose = async () => { if (!closed) { closeSync(fd); closed = true; } if (handle) prepared.delete(handle); assertSafePath(project, directory); await rm(directory, { recursive: true, force: true }); };
    return {
      append(data) {
        if (closed) throw invalid(); const count = decodedBase64Length(data);
        if (decodedTotal > ASSET_QUOTA_BYTES - count) throw new DesignCanvasError('ASSET_QUOTA_EXCEEDED', 'One transaction can decode at most 500 MB; retry deduplicated assets separately');
        decodedTotal += count; const bytes = Buffer.from(data, 'base64');
        let offset = 0; while (offset < bytes.length) offset += writeSync(fd, bytes, offset, bytes.length - offset);
        hash.update(bytes); size += bytes.length;
      },
      finish() {
        if (handle) return handle; if (closed || !size) throw invalid();
        fsyncSync(fd); const stat = fstatSync(fd); closeSync(fd); closed = true;
        handle = Object.freeze({ prepared: true });
        prepared.set(handle, { projectRoot: project.root, directory, file: path, object: hash.digest('hex'), byteLength: size, device: stat.dev, inode: stat.ino, dispose }); return handle;
      }, dispose,
    };
  };
}

export async function disposePreparedAssets(value: unknown): Promise<void> {
  const seen = new Set<object>();
  const visit = async (item: unknown): Promise<void> => {
    if (!item || typeof item !== 'object' || seen.has(item)) return; seen.add(item);
    if (isPreparedAsset(item)) { await prepared.get(item)!.dispose(); return; }
    for (const child of Object.values(item)) await visit(child);
  };
  await visit(value);
}
