import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { DesignCanvasError } from './errors.js';
import { isFsError, validateTaskId } from './paths.js';
import type { ProjectContext } from './project.js';

interface Claim { pid: number; ticket: number }
async function directory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.()) throw new DesignCanvasError('UNSAFE_PATH', 'Runtime must be a privately owned directory');
  await chmod(path, 0o700);
}
export async function taskLockDirectory(project: ProjectContext, taskId: string): Promise<string> {
  validateTaskId(taskId);
  if (project.runtimeRoot === project.dataRoot || project.runtimeRoot.startsWith(`${project.dataRoot}/`)) throw new DesignCanvasError('UNSAFE_PATH', 'Runtime cannot be canonical task data');
  let path = project.runtimeRoot;
  await directory(path);
  for (const part of [project.projectHash, 'locks', taskId]) { path = join(path, part); await directory(path); }
  return path;
}
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { if (isFsError(error, 'ESRCH')) return false; return true; }
}
async function claims(path: string): Promise<Map<string, Claim>> {
  const result = new Map<string, Claim>();
  for (const name of await readdir(path)) {
    if (!/^\d+-[a-f0-9-]+\.json$/.test(name)) continue;
    const pid = Number(name.split('-')[0]);
    const filePath = join(path, name);
    if (!alive(pid)) { await unlink(filePath).catch(error => { if (!isFsError(error, 'ENOENT')) throw error; }); continue; }
    try {
      const file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
      let claim: Claim;
      try { claim = JSON.parse(await file.readFile('utf8')) as Claim; } finally { await file.close(); }
      if (claim.pid !== pid || !Number.isSafeInteger(claim.ticket) || claim.ticket < 0) throw new DesignCanvasError('LOCK_CORRUPT', 'Runtime lock record is invalid');
      result.set(name, claim);
    } catch (error) { if (!isFsError(error, 'ENOENT')) throw error; }
  }
  return result;
}
/** Lamport bakery exclusion: unique contender files avoid unsafe stale-lock unlink races.
 * ticket=0 means choosing. Dead processes own uniquely named claims, safe to remove.
 * Live owners are never stolen, including suspended processes; timeout fails closed.
 */
export async function withTaskLock<T>(project: ProjectContext, taskId: string, action: () => Promise<T>, timeoutMs = 10_000): Promise<T> {
  const directoryPath = await taskLockDirectory(project, taskId);
  const name = `${process.pid}-${randomUUID()}.json`;
  const path = join(directoryPath, name);
  const temporary = `${path}.tmp`;
  const publish = async (ticket: number) => {
    const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { await file.writeFile(JSON.stringify({ pid: process.pid, ticket })); } finally { await file.close(); }
    await rename(temporary, path);
  };
  try {
    await publish(0);
    const ticket = Math.max(0, ...[...(await claims(directoryPath)).values()].map(claim => claim.ticket)) + 1;
    if (!Number.isSafeInteger(ticket)) throw new DesignCanvasError('LOCK_BUSY', 'Lock ticket capacity reached', { retryable: true });
    await publish(ticket);
    const start = Date.now();
    for (;;) {
      const blocked = [...(await claims(directoryPath))].some(([other, claim]) => other !== name && (claim.ticket === 0 || claim.ticket < ticket || (claim.ticket === ticket && other < name)));
      if (!blocked) return await action();
      if (Date.now() - start >= timeoutMs) throw new DesignCanvasError('LOCK_BUSY', 'Task is busy', { retryable: true });
      await setTimeout(5);
    }
  } finally {
    for (const file of [path, temporary]) await unlink(file).catch(error => { if (!isFsError(error, 'ENOENT')) throw error; });
  }
}
