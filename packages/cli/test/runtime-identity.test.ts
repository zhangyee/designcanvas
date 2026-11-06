import { readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { service } from '../../server/test/fixture.js';
import { getRuntime, startServer } from '../../server/src/runtime.js';
import { execute } from '../src/server-client.js';
const incompatible = { runtimeDigest: 'f'.repeat(64), commandProtocolVersion: 1, releaseVersion: '0.2.0', sourceRevision: 'a'.repeat(40), buildKind: 'development' };
it('exposes authenticated execution and release identity and reuses exact execution bytes', async () => {
  const s = await service(); const health = await (await s.cli('/health')).json();
  expect(health).toMatchObject({ runtimeDigest: expect.stringMatching(/^[a-f0-9]{64}$/), commandProtocolVersion: 1, releaseVersion: '0.2.0' });
  expect(await startServer(s.project)).toEqual(s.runtime);
});
it('rejects incompatible live service before project ensure repairs metadata and preserves its descriptor', async () => {
  const s = await service({ executionIdentity: incompatible });
  vi.stubEnv('DESIGNCANVAS_RUNTIME_ROOT', s.project.runtimeRoot);
  try {
    await rm(join(s.project.dataRoot, 'project.json')); const path = join(s.project.runtimeRoot, s.project.projectHash, 'server.json'); const before = await readFile(path);
    await expect(execute('project ensure', { schemaVersion: 1 }, s.project.root)).rejects.toMatchObject({ code: 'RUNTIME_VERSION_MISMATCH' });
    expect(await stat(join(s.project.dataRoot, 'project.json')).catch(() => null)).toBeNull();
    expect(await readFile(path)).toEqual(before); expect((await getRuntime(s.project))?.instanceId).toBe(s.runtime.instanceId);
  } finally { vi.unstubAllEnvs(); }
});
it('rejects incompatible live mutation without replacing or stopping the healthy process', async () => {
  const s = await service({ executionIdentity: incompatible }); vi.stubEnv('DESIGNCANVAS_RUNTIME_ROOT', s.project.runtimeRoot);
  try {
    await expect(execute('task create', { schemaVersion: 1, name: 'must not commit' }, s.project.root)).rejects.toMatchObject({ code: 'RUNTIME_VERSION_MISMATCH' });
    expect(await execute('status', { schemaVersion: 1 }, s.project.root)).toMatchObject({ running: true });
    expect((await getRuntime(s.project))?.instanceId).toBe(s.runtime.instanceId);
  } finally { vi.unstubAllEnvs(); }
});
it('reuses execution identity after instruction/source metadata changes', async () => {
  const s = await service();
  const execution = { runtimeDigest: s.runtime.runtimeDigest!, commandProtocolVersion: 1 as const, releaseVersion: '0.2.0' as const, sourceRevision: 'b'.repeat(40), buildKind: 'development' as const };
  expect(await startServer(s.project, { executionIdentity: execution })).toEqual(s.runtime);
});
it('preserves a healthy service with a malformed descriptor instead of reporting offline', async () => {
  const s = await service(); const path = join(s.project.runtimeRoot, s.project.projectHash, 'server.json'); const original = await readFile(path);
  const { writeFile } = await import('node:fs/promises');
  const malformed = JSON.stringify({ ...s.runtime, projectHash: 'malformed' }); await writeFile(path, malformed);
  try {
    await expect(getRuntime(s.project)).rejects.toMatchObject({ code: 'RUNTIME_DESCRIPTOR_INVALID' });
    expect(await readFile(path, 'utf8')).toBe(malformed); expect((await s.cli('/health')).status).toBe(200);
  } finally { await writeFile(path, original, { mode: 0o600 }); }
});
it('preserves authenticated services whose instance identity differs from their descriptor', async () => {
  const s = await service(); const path = join(s.project.runtimeRoot, s.project.projectHash, 'server.json'); const original = await readFile(path);
  const { writeFile } = await import('node:fs/promises'); await writeFile(path, JSON.stringify({ ...s.runtime, instanceId: 'different-instance' }));
  try {
    await expect(getRuntime(s.project)).rejects.toMatchObject({ code: 'RUNTIME_IDENTITY_MISMATCH' });
    expect((await s.cli('/health')).status).toBe(200); expect(await stat(path)).toBeTruthy();
  } finally { await writeFile(path, original, { mode: 0o600 }); }
});

it('keeps legacy authenticated services observable and explicitly stoppable while refusing mutations', async () => {
  const s = await service({ executionIdentity: {} }); vi.stubEnv('DESIGNCANVAS_RUNTIME_ROOT', s.project.runtimeRoot);
  try {
    await expect(execute('project ensure', { schemaVersion: 1 }, s.project.root)).rejects.toMatchObject({ code: 'RUNTIME_VERSION_MISMATCH' });
    expect(await execute('status', { schemaVersion: 1 }, s.project.root)).toMatchObject({ running: true });
    await execute('stop', { schemaVersion: 1 }, s.project.root); expect(await getRuntime(s.project)).toBeNull();
  } finally { vi.unstubAllEnvs(); }
});
it('preserves an authenticated malformed health response rather than allowing offline mutation', async () => {
  const s = await service(); const path = join(s.project.runtimeRoot, s.project.projectHash, 'server.json'); const original = await readFile(path);
  const { writeFile } = await import('node:fs/promises'); const { createServer } = await import('node:http');
  const malformed = createServer((request, response) => { response.statusCode = request.headers.authorization === `Bearer ${s.token}` ? 200 : 401; response.end('{invalid health'); });
  await new Promise<void>(resolve => malformed.listen(0, '127.0.0.1', resolve)); const address = malformed.address(); if (!address || typeof address === 'string') throw new Error('Missing fixture address');
  await writeFile(path, JSON.stringify({ ...s.runtime, port: address.port }));
  try {
    await expect(getRuntime(s.project)).rejects.toMatchObject({ code: 'RUNTIME_IDENTITY_MISMATCH' });
    expect(await stat(path)).toBeTruthy();
  } finally { await writeFile(path, original, { mode: 0o600 }); await new Promise<void>(resolve => malformed.close(() => resolve())); }
});
it.each(['matching', 'incompatible'])('preserves a %s live service when its authentication file is missing before built-CLI project ensure', async kind => {
  const s = await service(kind === 'incompatible' ? { executionIdentity: incompatible } : {});
  const directory = join(s.project.runtimeRoot, s.project.projectHash); const descriptor = join(directory, 'server.json');
  const original = await readFile(descriptor); const metadata = join(s.project.dataRoot, 'project.json'); const token = join(directory, 'cli-token');
  await rm(token); await rm(metadata);
  const { spawn } = await import('node:child_process'); const { resolve } = await import('node:path');
  const result = await new Promise<{ exitCode: number | null; stdout: string; stderr: string }>((done, reject) => {
    const child = spawn(process.execPath, [resolve('packages/cli/dist/bin.js'), 'project', 'ensure', '--json'], { cwd: s.project.root, env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: s.project.runtimeRoot }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = ''; child.stdout.on('data', bytes => { stdout += bytes; }); child.stderr.on('data', bytes => { stderr += bytes; });
    child.once('error', reject); child.once('close', exitCode => done({ exitCode, stdout, stderr }));
  });
  const current = await readFile(descriptor).catch(() => null);
  expect({ exitCode: result.exitCode, code: JSON.parse(result.stdout).error?.code, descriptorPreserved: current?.equals(original) ?? false, metadataExists: Boolean(await stat(metadata).catch(() => null)), tokenExists: Boolean(await stat(token).catch(() => null)), health: (await s.cli('/health')).status }).toEqual({ exitCode: 1, code: 'RUNTIME_AUTHENTICATION_UNAVAILABLE', descriptorPreserved: true, metadataExists: false, tokenExists: false, health: 200 });
  expect(result.stdout + result.stderr).not.toContain(s.token);
});
