import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { DesignCanvasError } from './errors.js';
import { isFsError, validateTaskId } from './paths.js';
import type { ProjectContext } from './project.js';
import { processIdentityChanged, readProcessIdentities, validProcessIdentity } from './process-identity.js';
import type { ProcessIdentity, ProcessIdentityProbe } from './process-identity.js';

interface Claim extends ProcessIdentity { schemaVersion: 1 | 2; pid: number; ticket: number }
// A v1 reader must reject an unknown boot ID, never mistake it for a different boot.
const claimVersion = (identity: ProcessIdentity) => identity.bootId === null ? 2 : 1;
async function directory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.()) throw new DesignCanvasError('UNSAFE_PATH', 'Runtime must be a privately owned directory');
  await chmod(path, 0o700);
}
async function lockDirectory(project: ProjectContext, taskId: string, namespace: 'locks' | 'comments-locks'): Promise<string> {
  validateTaskId(taskId);
  if (project.runtimeRoot === project.dataRoot || project.runtimeRoot.startsWith(`${project.dataRoot}/`)) throw new DesignCanvasError('UNSAFE_PATH', 'Runtime cannot be canonical task data');
  let path = project.runtimeRoot;
  await directory(path);
  for (const part of [project.projectHash, namespace, taskId]) { path = join(path, part); await directory(path); }
  return path;
}
export async function taskLockDirectory(project: ProjectContext, taskId: string): Promise<string> {
  return lockDirectory(project, taskId, 'locks');
}
function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) { if (isFsError(error, 'ESRCH')) return false; return true; }
}
async function probeIdentities(probe: ProcessIdentityProbe, pids: number[]): Promise<ReadonlyMap<number, ProcessIdentity | null>> {
  try {
    const identities = await probe(pids);
    if (identities.size !== pids.length || pids.some(pid => {
      const identity = identities.get(pid);
      return !identities.has(pid) || (identity !== null && (!validProcessIdentity(identity) || Object.keys(identity).sort().join(',') !== 'bootId,startedAt'));
    })) throw new Error('Invalid process identity output');
    return identities;
  } catch (error) {
    if (error instanceof DesignCanvasError && error.code === 'LOCK_IDENTITY_UNAVAILABLE') throw error;
    throw new DesignCanvasError('LOCK_IDENTITY_UNAVAILABLE', 'Cannot verify the process owning a runtime lock. Check access to macOS proc_pidinfo and retry.', { retryable: true });
  }
}
async function claims(path: string, owner: ProcessIdentity, identities: Map<number, ProcessIdentity | null>, probe: ProcessIdentityProbe): Promise<Map<string, Claim>> {
  const result = new Map<string, Claim>();
  for (const name of await readdir(path)) {
    if (!/^\d+-[a-f0-9-]+\.json$/.test(name)) continue;
    const pid = Number(name.split('-')[0]);
    const filePath = join(path, name);
    try {
      const file = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
      let claim: Claim;
      try {
        const input: unknown = JSON.parse(await file.readFile('utf8'));
        if (!validProcessIdentity(input)) throw new Error('Invalid identity');
        claim = input as Claim;
        if (Object.keys(claim).sort().join(',') !== 'bootId,pid,schemaVersion,startedAt,ticket' || claim.schemaVersion !== claimVersion(claim) || claim.pid !== pid || !Number.isSafeInteger(pid) || pid <= 0 || !Number.isSafeInteger(claim.ticket) || claim.ticket < 0) throw new Error('Invalid claim');
      } catch { throw new DesignCanvasError('LOCK_CORRUPT', 'Runtime lock record is invalid'); } finally { await file.close(); }
      if ((claim.bootId !== null && owner.bootId !== null && claim.bootId !== owner.bootId) || !alive(pid)) { await unlink(filePath).catch(error => { if (!isFsError(error, 'ENOENT')) throw error; }); continue; }
      result.set(name, claim);
    } catch (error) { if (!isFsError(error, 'ENOENT')) throw error; }
  }
  // A newly published claim may belong to a reused PID. Cached proof for an old
  // incarnation must never be used to remove that new live owner's claim.
  const missing = [...new Set([...result.values()].filter(claim => {
    const identity = identities.get(claim.pid);
    return !identities.has(claim.pid) || (claim.pid !== process.pid && (!identity || processIdentityChanged(identity, claim)));
  }).map(claim => claim.pid))];
  if (missing.length) for (const [pid, identity] of await probeIdentities(probe, missing)) identities.set(pid, identity);
  for (const [name, claim] of result) {
    const identity = identities.get(claim.pid);
    if (!identity && alive(claim.pid)) throw new DesignCanvasError('LOCK_IDENTITY_UNAVAILABLE', 'Cannot verify a live lock owner. Check macOS proc_pidinfo access or retry after the owner exits.', { retryable: true });
    if (!identity || processIdentityChanged(identity, claim)) {
      await unlink(join(path, name)).catch(error => { if (!isFsError(error, 'ENOENT')) throw error; });
      result.delete(name);
    }
  }
  return result;
}
/** Lamport bakery exclusion: unique contender files avoid unsafe stale-lock unlink races.
 * ticket=0 means choosing. Dead processes own uniquely named claims, safe to remove.
 * Claims require microsecond process start time and include the boot UUID when
 * visible. Live owners are never stolen, including suspended ones.
 */
export async function withTaskLock<T>(project: ProjectContext, taskId: string, action: () => Promise<T>, timeoutMs = 10_000, probe: ProcessIdentityProbe = readProcessIdentities): Promise<T> {
  return withBakeryLock(await taskLockDirectory(project, taskId), action, timeoutMs, probe, 'LOCK_BUSY');
}
/** Independent exclusion: callers must never nest this with a design task lock. */
export async function withCommentsLock<T>(project: ProjectContext, taskId: string, action: () => Promise<T>): Promise<T> {
  return withBakeryLock(await lockDirectory(project, taskId, 'comments-locks'), action, 2_000, readProcessIdentities, 'COMMENTS_LOCK_BUSY');
}
async function withBakeryLock<T>(directoryPath: string, action: () => Promise<T>, timeoutMs: number, probe: ProcessIdentityProbe, busyCode: string): Promise<T> {
  const identities = new Map(await probeIdentities(probe, [process.pid]));
  const owner = identities.get(process.pid);
  if (!owner) throw new DesignCanvasError('LOCK_IDENTITY_UNAVAILABLE', 'Cannot identify this process. Check macOS proc_pidinfo access before retrying.', { retryable: true });
  const name = `${process.pid}-${randomUUID()}.json`;
  const path = join(directoryPath, name);
  const temporary = `${path}.tmp`;
  const publish = async (ticket: number) => {
    const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { await file.writeFile(JSON.stringify({ schemaVersion: claimVersion(owner), pid: process.pid, ticket, ...owner })); } finally { await file.close(); }
    await rename(temporary, path);
  };
  try {
    await publish(0);
    const ticket = Math.max(0, ...[...(await claims(directoryPath, owner, identities, probe)).values()].map(claim => claim.ticket)) + 1;
    if (!Number.isSafeInteger(ticket)) throw new DesignCanvasError(busyCode, 'Lock ticket capacity reached', { retryable: true });
    await publish(ticket);
    const start = Date.now();
    const blockedBy = (records: Map<string, Claim>) => [...records].some(([other, claim]) => other !== name && (claim.ticket === 0 || claim.ticket < ticket || (claim.ticket === ticket && other < name)));
    for (;;) {
      const blocked = blockedBy(await claims(directoryPath, owner, identities, probe));
      if (!blocked) return await action();
      if (Date.now() - start >= timeoutMs) {
        // Recheck peer incarnations once at timeout, covering PID reuse during
        // this wait without spawning native probes on every 5ms polling pass.
        identities.clear(); identities.set(process.pid, owner);
        if (!blockedBy(await claims(directoryPath, owner, identities, probe))) return await action();
        throw new DesignCanvasError(busyCode, 'Task is busy', { retryable: true });
      }
      await setTimeout(5);
    }
  } finally {
    for (const file of [path, temporary]) await unlink(file).catch(error => { if (!isFsError(error, 'ENOENT')) throw error; });
  }
}
