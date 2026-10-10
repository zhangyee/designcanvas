import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { DesignCanvasError } from './errors.js';
import { assertSafePath, isFsError, readPrivateFile, syncParent, taskObjectPath } from './paths.js';
import type { Sha256, TaskContext } from './paths.js';
import { preparedAssetInfo } from './asset-input.js';
import type { PreparedAsset } from './asset-input.js';

async function objectFile(task: TaskContext, sha: string) {
  const path = taskObjectPath(task, sha);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(error => { if (isFsError(error, 'ENOENT')) throw new DesignCanvasError('OBJECT_NOT_FOUND', 'Object does not exist'); throw error; });
  const stat = await file.stat();
  if (!stat.isFile() || stat.uid !== process.getuid?.()) { await file.close(); throw new DesignCanvasError('PRIVATE_STORAGE_PERMISSIONS', 'Object must be owned by the current account'); }
  if ((stat.mode & 0o777) !== 0o600) await file.chmod(0o600);
  return file;
}
export async function getObjectSize(task: TaskContext, sha: string): Promise<number> { const file = await objectFile(task, sha); try { return (await file.stat()).size; } finally { await file.close(); } }
export async function inspectObject(task: TaskContext, sha: string): Promise<{ byteLength: number; head: Buffer }> {
  const file = await objectFile(task, sha);
  try { const byteLength = (await file.stat()).size; const head = Buffer.alloc(Math.min(48, byteLength)); const { bytesRead } = await file.read(head, 0, head.length, 0); return { byteLength, head: head.subarray(0, bytesRead) }; }
  finally { await file.close(); }
}
export async function* streamObject(task: TaskContext, sha: string): AsyncGenerator<Buffer> {
  const file = await objectFile(task, sha); const hash = createHash('sha256');
  try {
    const buffer = Buffer.alloc(1024 * 1024);
    while (true) { const { bytesRead } = await file.read(buffer); if (!bytesRead) break; const part = Buffer.from(buffer.subarray(0, bytesRead)); hash.update(part); yield part; }
    if (hash.digest('hex') !== sha) throw new DesignCanvasError('OBJECT_CORRUPT', 'Object digest does not match its ID');
  } finally { await file.close(); }
}
export async function verifyObject(task: TaskContext, sha: string): Promise<void> { for await (const _part of streamObject(task, sha)) { /* Streaming integrity check without gathering bytes. */ } }

/** Binary import publication stays in the task store and under the transaction
 * lock. Copy/hash into a same-volume private file, then publish with no clobber. */
export async function putPreparedObject(task: TaskContext, input: PreparedAsset): Promise<Sha256> {
  const info = preparedAssetInfo(input, task.project); const sha = info.object; const destination = taskObjectPath(task, sha);
  try { await verifyObject(task, sha); return sha; } catch (error) { if (!(error instanceof DesignCanvasError) || error.code !== 'OBJECT_NOT_FOUND') throw error; }
  const source = await open(assertSafePath(task.project, info.file), constants.O_RDONLY | constants.O_NOFOLLOW);
  const temporary = assertSafePath(task.project, join(task.root, 'objects', '.object-' + randomUUID()));
  let target;
  try {
    const stat = await source.stat(); if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.dev !== info.device || stat.ino !== info.inode || stat.size !== info.byteLength || (stat.mode & 0o777) !== 0o600) throw new DesignCanvasError('INVALID_ASSET_HANDLE', 'Staged input identity changed');
    target = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    const hash = createHash('sha256'); const buffer = Buffer.alloc(1024 * 1024); let size = 0;
    while (true) { const { bytesRead } = await source.read(buffer); if (!bytesRead) break; const part = buffer.subarray(0, bytesRead); hash.update(part); size += bytesRead; await target.writeFile(part); }
    if (size !== info.byteLength || hash.digest('hex') !== sha) throw new DesignCanvasError('INVALID_ASSET_HANDLE', 'Staged input bytes changed');
    await target.sync(); await target.close(); target = undefined;
    assertSafePath(task.project, destination);
    try { await link(temporary, destination); } catch (error) { if (!isFsError(error, 'EEXIST')) throw error; await verifyObject(task, sha); }
    await syncParent(task.project, destination); return sha;
  } finally { await source.close(); await target?.close(); await unlink(temporary).catch(error => { if (!isFsError(error, 'ENOENT')) throw error; }); }
}

export async function getObject(task: TaskContext, sha: string): Promise<Uint8Array> {
  const path = taskObjectPath(task, sha);
  let bytes: Buffer;
  try { bytes = await readPrivateFile(task.project, path); } catch (error) {
    if (isFsError(error, 'ENOENT')) throw new DesignCanvasError('OBJECT_NOT_FOUND', 'Object does not exist');
    throw error;
  }
  if (createHash('sha256').update(bytes).digest('hex') !== sha) throw new DesignCanvasError('OBJECT_CORRUPT', 'Object digest does not match its ID');
  return bytes;
}
export async function putObject(task: TaskContext, bytes: Uint8Array): Promise<Sha256> {
  const captured = Buffer.from(bytes);
  const sha = createHash('sha256').update(captured).digest('hex');
  const destination = taskObjectPath(task, sha);
  try { await getObject(task, sha); return sha; } catch (error) {
    if (!(error instanceof DesignCanvasError) || error.code !== 'OBJECT_NOT_FOUND') throw error;
  }
  // Write privately, then hard-link as an atomic no-clobber publication point.
  const temporary = assertSafePath(task.project, join(task.root, 'objects', `.object-${randomUUID()}`));
  const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await file.writeFile(captured);
    await file.sync();
    await file.close();
    assertSafePath(task.project, destination);
    try { await link(temporary, destination); } catch (error) {
      if (!isFsError(error, 'EEXIST')) throw error;
      await getObject(task, sha);
    }
    await syncParent(task.project, destination);
    return sha;
  } finally {
    await file.close();
    await unlink(temporary);
  }
}
