import { readFile, stat, writeFile, readdir, symlink, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { startServer, stopServer, getRuntime } from '../src/index.js';
import { service } from './fixture.js';
import { request } from 'node:http';
it('reuses a healthy loopback random-port runtime and protects its token', async () => {
  const s = await service(); const again = await startServer(s.project);
  expect(again).toEqual(s.runtime); expect(again.host).toBe('127.0.0.1'); expect(again.port).toBeGreaterThan(0);
  expect((await stat(join(s.project.runtimeRoot, s.project.projectHash, 'cli-token'))).mode & 0o777).toBe(0o600);
  await stopServer(s.project); expect(await getRuntime(s.project)).toBeNull();
});
it('keeps an authenticated request alive while its body is arriving past the idle deadline', async () => {
  const s = await service({ idleMs: 250 });
  const body = JSON.stringify({ command: 'task show', input: { schemaVersion: 1, taskId: s.taskId } });
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const req = request(s.origin + '/internal/command', { method: 'POST', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject); req.write(body.slice(0, 1)); setTimeout(() => req.end(body.slice(1)), 600);
  });
  expect(status).toBe(200);
});
it('serializes concurrent starts into one service', async () => {
  const s = await service(); await stopServer(s.project);
  const [left, right] = await Promise.all([startServer(s.project), startServer(s.project)]);
  expect(left.instanceId).toBe(right.instanceId);
});
it('does not follow runtime token symlinks', async () => {
  const s = await service(); const path = join(s.project.runtimeRoot, s.project.projectHash, 'cli-token');
  const original = await readFile(path); const target = join(s.project.root, 'outside-token'); await writeFile(target, original, { mode: 0o600 });
  await unlink(path); await symlink(target, path);
  await expect(getRuntime(s.project)).rejects.toMatchObject({ code: 'RUNTIME_AUTHENTICATION_UNAVAILABLE' });
  expect(await readFile(target)).toEqual(original);
  expect(JSON.parse(await readFile(join(s.project.runtimeRoot, s.project.projectHash, 'server.json'), 'utf8')).instanceId).toBe(s.runtime.instanceId);
  expect((await s.cli('/health')).status).toBe(200);
});
it('cleans stale descriptors without signalling their PID and exits after idle timeout', async () => {
  const s = await service(); await stopServer(s.project);
  const path = join(s.project.runtimeRoot, s.project.projectHash, 'server.json');
  await writeFile(path, JSON.stringify({ ...s.runtime, port: 1, pid: process.pid }), { mode: 0o600 });
  // A readable credential isolates stale-socket recovery from missing-auth failure.
  await writeFile(join(s.project.runtimeRoot, s.project.projectHash, 'cli-token'), s.token, { mode: 0o600 });
  expect(await getRuntime(s.project)).toBeNull(); expect(process.kill(process.pid, 0)).toBe(true);
  await startServer(s.project, { idleMs: 50 }); await new Promise(resolve => setTimeout(resolve, 150));
  expect(await getRuntime(s.project)).toBeNull();
});
it('rotates bounded runtime logs without command inputs or credentials', async () => {
  const s = await service({ logMaxBytes: 250 });
  for (let i = 0; i < 14; i++) await s.cli('/internal/command', { command: 'task show', input: { schemaVersion: 1, taskId: s.taskId, secret: 'DESIGN-BODY-SECRET' } });
  const directory = join(s.project.runtimeRoot, s.project.projectHash, 'logs'); const files = await readdir(directory);
  expect(files.length).toBeLessThanOrEqual(2);
  for (const file of files) { const bytes = await readFile(join(directory, file), 'utf8'); expect(Buffer.byteLength(bytes)).toBeLessThanOrEqual(250); expect(bytes).not.toContain('DESIGN-BODY-SECRET'); expect(bytes).not.toContain(s.token); }
});
