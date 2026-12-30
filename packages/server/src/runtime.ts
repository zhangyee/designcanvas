import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { createAdaptorServer } from '@hono/node-server';
import type { Server } from 'node:http';
import { DesignCanvasError, isFsError, processIdentityChanged, readProcessIdentities, validProcessIdentity, withTaskLock } from '@designcanvas/core';
import type { ProcessIdentity } from '@designcanvas/core';
import type { ProjectContext } from '@designcanvas/core';
import { secret } from './auth.js';
import { executionIdentity, assertExecutionIdentity, type ExecutionIdentity } from '../../cli/src/distribution/runtime-identity.js';
import { createApp } from './app.js';
export interface RuntimeDescriptor extends Partial<ExecutionIdentity> { schemaVersion: 1; host: '127.0.0.1'; port: number; pid: number; startedAt: string; projectHash: string; instanceId: string; processIdentity?: ProcessIdentity }
export interface ServerOptions { executionIdentity?: ExecutionIdentity; idleMs?: number; browserTokenMs?: number; sessionMs?: number; logMaxBytes?: number }
// Lock identity is reserved for runtime lifecycle, never a canonical task.
const runtimeLock = '00000000-0000-4000-8000-000000000000';
const services = new Map<string, { close: () => Promise<void> }>();
export const runtimeDirectory = (project: ProjectContext) => join(project.runtimeRoot, project.projectHash);
async function privateRead(path: string): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { const stat = await file.stat(); if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600) throw new DesignCanvasError('UNSAFE_RUNTIME', 'Runtime files must be private'); return await file.readFile('utf8'); }
  finally { await file.close(); }
}
async function writePrivate(path: string, contents: string): Promise<void> {
  const temporary = `${path}.${secret()}.tmp`;
  const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { await file.writeFile(contents); await file.sync(); } finally { await file.close(); }
  await rename(temporary, path);
}
async function removeDescriptor(project: ProjectContext): Promise<void> {
  for (const name of ['server.json', 'cli-token']) await unlink(join(runtimeDirectory(project), name)).catch(error => { if (!isFsError(error, 'ENOENT')) throw error; });
}
export async function runtimeToken(project: ProjectContext): Promise<string> { return privateRead(join(runtimeDirectory(project), 'cli-token')); }
async function inspect(project: ProjectContext): Promise<RuntimeDescriptor | null> {
  try {
    let value: RuntimeDescriptor;
    const bytes = await privateRead(join(runtimeDirectory(project), 'server.json'));
    try { value = JSON.parse(bytes) as RuntimeDescriptor; } catch { throw new DesignCanvasError('RUNTIME_DESCRIPTOR_INVALID', 'Runtime descriptor is malformed; run doctor before explicitly repairing the service'); }
    if (!value || typeof value !== 'object' || value.schemaVersion !== 1 || value.host !== '127.0.0.1' || !Number.isInteger(value.port) || value.port <= 0 || value.port > 65535 || value.projectHash !== project.projectHash || typeof value.instanceId !== 'string') throw new DesignCanvasError('RUNTIME_DESCRIPTOR_INVALID', 'Runtime descriptor is malformed; run doctor before explicitly repairing the service');
    let token: string;
    try { token = await runtimeToken(project); }
    catch (error) {
      if (error instanceof DesignCanvasError) throw error;
      throw new DesignCanvasError('RUNTIME_AUTHENTICATION_UNAVAILABLE', 'Existing service credentials are unavailable; inspect the runtime with doctor before explicitly repairing it');
    }
    const response = await fetch(`http://127.0.0.1:${value.port}/health`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(750), redirect: 'error' });
    let health: { projectHash?: string; pid?: number; instanceId?: string; startedAt?: string; processIdentity?: ProcessIdentity } & Partial<ExecutionIdentity>;
    try { health = await response.json() as typeof health; } catch { throw new DesignCanvasError('RUNTIME_IDENTITY_MISMATCH', 'Existing service returned malformed health identity'); }
    if (!response.ok) throw new DesignCanvasError('RUNTIME_AUTHENTICATION_FAILED', 'Cannot authenticate the existing service; inspect it with doctor');
    if (!health || health.projectHash !== project.projectHash || health.pid !== value.pid || health.instanceId !== value.instanceId || health.startedAt !== value.startedAt) throw new DesignCanvasError('RUNTIME_IDENTITY_MISMATCH', 'Authenticated service identity does not match its descriptor');
    if (value.processIdentity) {
      const identity = (await readProcessIdentities([value.pid])).get(value.pid);
      if (!identity || !validProcessIdentity(value.processIdentity) || processIdentityChanged(identity, value.processIdentity)
        || health.processIdentity?.bootId !== value.processIdentity.bootId || health.processIdentity.startedAt !== value.processIdentity.startedAt) throw new DesignCanvasError('RUNTIME_IDENTITY_MISMATCH', 'Authenticated service process identity does not match its descriptor');
    }
    for (const key of ['runtimeDigest', 'commandProtocolVersion', 'releaseVersion', 'sourceRevision', 'buildKind'] as const) if (value[key] !== health[key]) throw new DesignCanvasError('RUNTIME_IDENTITY_MISMATCH', 'Authenticated service execution identity does not match its descriptor');
    return value;
  } catch (error) {
    if (error instanceof DesignCanvasError) throw error;
    const cause = error instanceof Error ? error.cause : undefined;
    if ([error, cause].some(e => isFsError(e, 'EPERM') || isFsError(e, 'EACCES'))) {
      throw new DesignCanvasError('RUNTIME_ACCESS_DENIED', 'Cannot inspect the existing Studio service. Check runtime file and loopback access. Service state was preserved.', { retryable: true });
    }
    await removeDescriptor(project); return null;
  }
}
export async function getRuntime(project: ProjectContext): Promise<RuntimeDescriptor | null> {
  return withTaskLock(project, runtimeLock, () => inspect(project));
}
export async function startServer(project: ProjectContext, options: ServerOptions = {}): Promise<RuntimeDescriptor> {
  const execution = options.executionIdentity ?? await executionIdentity();
  return withTaskLock(project, runtimeLock, async () => {
    const existing = await inspect(project); if (existing) { assertExecutionIdentity(existing, execution); return existing; }
    const directory = runtimeDirectory(project); const logs = join(directory, 'logs');
    await mkdir(logs, { mode: 0o700, recursive: true });
    const logStat = await lstat(logs); if (!logStat.isDirectory() || logStat.isSymbolicLink() || logStat.uid !== process.getuid?.()) throw new DesignCanvasError('UNSAFE_RUNTIME', 'Log directory must be private');
    await chmod(logs, 0o700);
    const token = secret(); let origin = ''; let active = Date.now(); let requests = 0; let closing: Promise<void> | undefined;
    let logQueue = Promise.resolve(); const logMax = Math.max(128, options.logMaxBytes ?? 1024 * 1024);
    const log = (event: { command: string; durationMs: number; code: string; revision?: number }) => {
      const row = JSON.stringify(event) + '\n';
      logQueue = logQueue.then(async () => {
        const path = join(logs, 'server.log');
        const file = await open(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
        const size = (await file.stat()).size;
        if (size + Buffer.byteLength(row) > logMax) {
          await file.close(); await rename(path, join(logs, 'server.log.1'));
          await writePrivate(path, row);
        } else { try { await file.write(row); } finally { await file.close(); } }
      }).catch(() => { /* Logging must never change the outcome of a committed command. */ });
      return logQueue;
    };
    const instanceId = secret(); const startedAt = new Date().toISOString(); const processIdentity = (await readProcessIdentities([process.pid])).get(process.pid);
    if (!processIdentity) throw new DesignCanvasError('RUNTIME_IDENTITY_UNAVAILABLE', 'Cannot establish the local server process identity');
    const { app, dispose } = createApp(project, { ...options, token, origin: () => origin, stop: () => { void close(); }, activity: () => { active = Date.now(); }, busy: delta => { requests += delta; }, log, healthIdentity: () => ({ pid: process.pid, instanceId, startedAt, processIdentity, ...execution }) });
    const server = createAdaptorServer({ fetch: app.fetch }) as Server;
    try {
      await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); }); });
    } catch (error) {
      dispose();
      if (isFsError(error, 'EPERM') || isFsError(error, 'EACCES')) {
        throw new DesignCanvasError('SERVER_LISTEN_DENIED', 'Studio cannot listen on the local loopback interface. Saved work is intact. Request permission to listen on 127.0.0.1 and retry open.', { retryable: true });
      }
      throw error;
    }
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('Invalid server address');
    origin = `http://127.0.0.1:${address.port}`;
    const descriptor: RuntimeDescriptor = { schemaVersion: 1, host: '127.0.0.1', port: address.port, pid: process.pid, startedAt, projectHash: project.projectHash, instanceId, processIdentity, ...execution };
    const idleMs = options.idleMs ?? 30 * 60_000;
    const timer = setInterval(() => { if (requests === 0 && Date.now() - active >= idleMs) void close(); }, Math.min(idleMs, 30_000)); timer.unref();
    const close = (): Promise<void> => closing ??= (async () => {
      clearInterval(timer); dispose(); services.delete(project.root);
      await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
      await logQueue;
      await withTaskLock(project, runtimeLock, async () => {
        try { const current = JSON.parse(await privateRead(join(directory, 'server.json'))) as RuntimeDescriptor; if (current.instanceId === descriptor.instanceId) await removeDescriptor(project); }
        catch (error) { if (!isFsError(error, 'ENOENT')) throw error; }
      });
    })();
    try { await writePrivate(join(directory, 'cli-token'), token); await writePrivate(join(directory, 'server.json'), JSON.stringify(descriptor)); }
    catch (error) { clearInterval(timer); dispose(); server.close(); throw error; }
    services.set(project.root, { close }); return descriptor;
  });
}
export async function stopServer(project: ProjectContext): Promise<void> {
  const local = services.get(project.root); if (local) return local.close();
  const runtime = await getRuntime(project); if (!runtime) return;
  await fetch(`http://127.0.0.1:${runtime.port}/internal/stop`, { method: 'POST', headers: { authorization: `Bearer ${await runtimeToken(project)}` }, signal: AbortSignal.timeout(1000), redirect: 'error' });
  for (let i = 0; i < 100; i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
    if (!(await getRuntime(project))) return;
  }
  throw new DesignCanvasError('STOP_TIMEOUT', 'Service did not stop in time', { retryable: true });
}
