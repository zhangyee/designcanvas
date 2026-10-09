import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, rename, unlink } from 'node:fs/promises';
import { assertSafePath, isFsError, syncParent } from './paths.js';
import type { ProjectContext } from './project.js';

/** Same-volume durable atomic publication. Readers see the entire old or new file. */
export async function atomicWrite(project: ProjectContext, path: string, bytes: Uint8Array, beforeRename?: () => void | Promise<void>): Promise<void> {
  assertSafePath(project, path);
  const temporary = assertSafePath(project, `${path}.${randomUUID()}.tmp`);
  const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await file.writeFile(bytes);
    await file.sync();
    await file.close();
    await beforeRename?.();
    assertSafePath(project, path);
    await rename(temporary, path);
    await syncParent(project, path);
  } finally {
    await file.close();
    await unlink(temporary).catch(error => { if (!isFsError(error, 'ENOENT')) throw error; });
  }
}
export const jsonBytes = (value: unknown): Buffer => Buffer.from(`${JSON.stringify(value)}\n`);
