import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { DesignCanvasError } from './errors.js';
import { assertSafePath, isFsError, readPrivateFile, syncParent, taskObjectPath } from './paths.js';
import type { Sha256, TaskContext } from './paths.js';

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
