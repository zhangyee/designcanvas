import { constants } from 'node:fs';
import { lstat, mkdir, open, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { DesignCanvasError, isFsError, withTaskLock, type ProjectContext } from '@designcanvas/core';
import { canonicalJSON, DistributionError, executableSkillPath, requireDistribution as check, safePath, sha256, type DistributionFile, type DistributionManifestV1 } from './manifest.js';
import { publishOwnedDirectory } from '../export/secure-publisher.js';
import { BridgeError } from '../export/filesystem-bridge.js';
import { verifySkill } from './skill-bundle.js';
export const defaultCacheRoot = () => join(homedir(), 'Library/Caches/DesignCanvas/packages');
/** Read only fixed-policy paths, refusing every internal link and checking the opened inode. */
export async function regularRead(root: string, relativePath: string): Promise<Buffer> {
  check(safePath(relativePath), 'UNSAFE_PATH');
  let path = root;
  for (const part of ['', ...relativePath.split('/')]) {
    path = part ? join(path, part) : path; const info = await lstat(path);
    check(!info.isSymbolicLink() && (path === join(root, relativePath) ? info.isFile() && info.nlink === 1 : info.isDirectory()), 'SYMLINK');
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await file.stat(); const bytes = await file.readFile(); const after = await file.stat();
    check(before.isFile() && before.nlink === 1 && before.ino === after.ino && before.size === after.size && before.mtimeMs === after.mtimeMs, 'FROZEN_BYTES_CHANGED'); return bytes;
  } finally { await file.close(); }
}
export async function sealedRead(root: string, entry: DistributionFile): Promise<Buffer> {
  const bytes = await regularRead(root, entry.path);
  check(bytes.length === entry.size && sha256(bytes) === entry.sha256, 'FROZEN_BYTES_CHANGED'); return bytes;
}
export async function durableFile(path: string, bytes: Uint8Array, mode = 0o600): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, mode);
  try { await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
}
async function syncDirectory(path: string): Promise<void> { const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW); try { await file.sync(); } finally { await file.close(); } }
async function privateRoot(root: string): Promise<void> {
  await mkdir(root, { recursive: true, mode: 0o700 }); const info = await lstat(root);
  check(info.isDirectory() && !info.isSymbolicLink() && info.uid === process.getuid?.() && (info.mode & 0o077) === 0, 'UNSAFE_CACHE');
}
async function withCacheLock<T>(root: string, digest: string, action: () => Promise<T>): Promise<T> {
  const lock: ProjectContext = { root, dataRoot: join(root, '.unused-data'), runtimeRoot: join(root, '.locks'), projectHash: digest };
  try {
    await privateRoot(root);
    return await withTaskLock(lock, 'dc000000-0000-4000-8000-000000000013', action);
  } catch (error) {
    if (isFsError(error, 'EACCES') || isFsError(error, 'EPERM')) {
      throw new DistributionError('DISTRIBUTION_CACHE_PERMISSION', 'Cannot access the private DesignCanvas package cache. Check directory permissions and sandbox write access.');
    }
    throw error;
  }
}
export async function cacheRuntime(source: string, manifest: DistributionManifestV1, cacheRoot = defaultCacheRoot(), options: { afterCopy?: (path: string) => Promise<void> } = {}): Promise<string> {
  const root = resolve(cacheRoot);
  return withCacheLock(root, manifest.bundleDigest, async () => {
    const destination = join(root, manifest.bundleDigest);
    const existing = async () => {
      try { await lstat(destination); } catch (error) { if (isFsError(error, 'ENOENT')) return false; throw error; }
      check(canonicalJSON(await verifySkill(destination)) === canonicalJSON(manifest), 'CACHE_IDENTITY'); return true;
    };
    if (await existing()) return destination;
    const staging = join(root, '.staging-' + randomUUID()); await mkdir(staging, { mode: 0o700 });
    const owned = await lstat(staging);
    try {
      for (const entry of manifest.files) {
        await durableFile(join(staging, entry.path), await sealedRead(source, entry), executableSkillPath(entry.path) ? 0o700 : 0o600);
        await options.afterCopy?.(entry.path);
      }
      await durableFile(join(staging, 'bundle.json'), Buffer.from(canonicalJSON(manifest) + '\n'));
      await verifySkill(staging);
      // Sync children before the publication rename, not just their file contents.
      const directories = new Set(manifest.files.flatMap(entry => { const result: string[] = []; let path = dirname(entry.path); while (path !== '.') { result.push(path); path = dirname(path); } return result; }));
      for (const path of [...directories].sort((a, b) => b.length - a.length)) await syncDirectory(join(staging, path));
      await syncDirectory(staging);
      if (await existing()) return destination;
      const current = await lstat(staging); check(current.ino === owned.ino && current.dev === owned.dev && !current.isSymbolicLink(), 'CACHE_REPLACED');
      try { await publishOwnedDirectory(root, basename(staging), manifest.bundleDigest, `${owned.dev}:${owned.ino}`); }
      catch (error) { throw new DistributionError(error instanceof BridgeError && error.errno === 17 ? 'DISTRIBUTION_CACHE_EXISTS' : 'DISTRIBUTION_CACHE_PUBLICATION', 'Runtime cache publication failed; existing entries were preserved'); }
      check(canonicalJSON(await verifySkill(destination)) === canonicalJSON(manifest), 'CACHE_IDENTITY');
      return destination;
    } finally {
      // Never remove a replacement or sweep another process's interrupted copy.
      const current = await lstat(staging).catch(error => { if (isFsError(error, 'ENOENT')) return null; throw error; });
      if (current?.ino === owned.ino && current.dev === owned.dev) await rm(staging, { recursive: true });
    }
  });
}
export function distributionFailure(error: unknown): never {
  if (error instanceof DistributionError || (error instanceof DesignCanvasError && /^(RUNTIME_|LOCK_|COMMENTS_LOCK_)/.test(error.code))) throw error;
  if (isFsError(error, 'EACCES') || isFsError(error, 'EPERM')) throw new DistributionError('DISTRIBUTION_PERMISSION', 'Access denied during preparation. Check sandbox permissions for the Skill, DesignCanvas cache and target project.');
  throw new DistributionError('DISTRIBUTION_IO', error instanceof Error ? error.message : 'Runtime preparation failed');
}
