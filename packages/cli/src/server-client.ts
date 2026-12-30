import { z } from 'zod';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { DesignCanvasError, encodeJsonStream, openProject } from '@designcanvas/core';
import type { ProjectContext } from '@designcanvas/core';
import { getRuntime, runtimeToken } from '../../server/src/index.js';
import type { RuntimeDescriptor } from '../../server/src/index.js';
import { assertExecutionIdentity, executionIdentity } from './distribution/runtime-identity.js';
import { executeOffline } from './offline-client.js';
import type { ErrorEnvelope, SuccessEnvelope } from './envelope.js';
export async function internalRequest(project: ProjectContext, path: string, body: unknown, runtime?: RuntimeDescriptor, signal?: AbortSignal): Promise<Response> {
  const descriptor = runtime ?? await getRuntime(project);
  if (!descriptor) throw new DesignCanvasError('SERVER_OFFLINE', 'Local service is not running', { retryable: true });
  try {
    const options = { method: 'POST', headers: { authorization: `Bearer ${await runtimeToken(project)}`, 'content-type': 'application/json' }, body: Readable.toWeb(Readable.from(encodeJsonStream(body, project))) as ReadableStream<Uint8Array>, redirect: 'error', duplex: 'half', ...(signal ? { signal } : {}) } as RequestInit & { duplex: 'half' };
    return await fetch(`http://127.0.0.1:${descriptor.port}${path}`, options);
  } catch { throw new DesignCanvasError('SERVER_CONNECTION_LOST', 'Local service disconnected; inspect current state before retrying', { retryable: false }); }
}
export async function executeOnline(project: ProjectContext, command: string, input: unknown, runtime?: RuntimeDescriptor): Promise<unknown> {
  const descriptor = runtime ?? await getRuntime(project);
  if (descriptor) assertExecutionIdentity(descriptor, await executionIdentity());
  const response = await internalRequest(project, '/internal/command', { command, input }, descriptor ?? undefined);
  const envelope = await response.json() as SuccessEnvelope<unknown> | ErrorEnvelope;
  if (envelope.schemaVersion !== 1 || typeof envelope.ok !== 'boolean') throw new DesignCanvasError('INVALID_SERVER_RESPONSE', 'Local service returned an invalid envelope');
  if (!envelope.ok) throw new DesignCanvasError(envelope.error.code, envelope.error.message, { retryable: envelope.error.retryable, ...(envelope.error.details === undefined ? {} : { details: envelope.error.details }) });
  return envelope.data;
}
export async function execute(command: string, input: unknown, root: string): Promise<unknown> {
  if (['status', 'stop', 'doctor'].includes(command) || command.startsWith('skill ')) return executeOffline(command, input, root);
  let project: ProjectContext;
  try { project = openProject(root); } catch { return executeOffline(command, input, root); }
  const runtime = await getRuntime(project);
  if (runtime) assertExecutionIdentity(runtime, await executionIdentity());
  if (['init', 'project ensure', 'open'].includes(command)) return executeOffline(command, input, root);
  return runtime ? executeOnline(project, command, input, runtime) : executeOffline(command, input, root);
}
const startup = z.discriminatedUnion('ready', [
  z.object({ ready: z.literal(true) }),
  z.object({ ready: z.literal(false), code: z.string(), message: z.string(), retryable: z.boolean() }),
]);
export async function ensureServer(project: ProjectContext): Promise<RuntimeDescriptor> {
  const expected = await executionIdentity();
  const existing = await getRuntime(project); if (existing) { assertExecutionIdentity(existing, expected); return existing; }
  const child = spawn(process.execPath, [process.argv[1]!, '__serve', project.root], { shell: false, detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: project.runtimeRoot } });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { child.disconnect(); reject(new DesignCanvasError('SERVER_START_TIMEOUT', 'Local service did not start in time')); }, 10_000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', code => { clearTimeout(timer); reject(new DesignCanvasError('SERVER_START_FAILED', `Local service exited during startup (${code})`)); });
    child.once('message', message => {
      clearTimeout(timer);
      if (child.connected) child.disconnect();
      child.unref();
      const result = startup.safeParse(message);
      if (!result.success) reject(new DesignCanvasError('SERVER_START_FAILED', 'Invalid Studio startup response'));
      else if (result.data.ready) resolve();
      else reject(new DesignCanvasError(result.data.code, result.data.message, { retryable: result.data.retryable }));
    });
  });
  const runtime = await getRuntime(project); if (!runtime) throw new DesignCanvasError('SERVER_START_FAILED', 'Local service did not become healthy'); assertExecutionIdentity(runtime, expected); return runtime;
}
