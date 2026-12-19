import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, readFile, rename, stat, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyTransaction, createTask, openProject, openTask, putObject, readTask } from '@designcanvas/core';
import { document } from '../../core/test/transaction-fixture.js';
import { brief, fixture } from './cli-fixture.js';
import { startServer, stopServer } from '../../server/src/index.js';

beforeEach(() => { vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs')); vi.stubEnv('FAKE_ORCA_MODE', 'create'); });
afterEach(() => vi.unstubAllEnvs());

it('returns a redacted offline diagnosis with skipped health checks and Orca export capability checks', async () => {
  const f = await fixture(); await f.cli(['init']); const result = await f.cli(['doctor']);
  expect(result.envelope, result.stdout).toMatchObject({ schemaVersion: 1, ok: true, data: { healthy: true, checks: expect.arrayContaining([{ id: 'server-health', status: 'skip', code: 'SERVER_OFFLINE', action: 'Run open to start Studio' }, expect.objectContaining({ id: 'storage', status: 'pass' }), expect.objectContaining({ id: 'orca-export-capability', status: 'pass' })]) } });
  expect(result.envelope.data.checks.map((check: any) => check.id)).not.toContain('exporter');
  expect(result.exitCode).toBe(0); expect(result.stdout.trim().split('\n')).toHaveLength(1); expect(result.stderr).toBe('');
  expect(result.stdout).not.toContain(f.project); expect(result.stdout).not.toMatch(/[a-f0-9]{64}/);
});

it('diagnoses healthy localhost runtime without exposing runtime credentials or project/design bytes', async () => {
  const f = await fixture(); await f.cli(['init']); await f.cli(['task', 'create'], { schemaVersion: 1, name: 'private-copy-do-not-share' });
  const project = openProject(f.project, { runtimeRoot: f.runtime }); await startServer(project);
  try { const token = await readFile(join(f.runtime, project.projectHash, 'cli-token'), 'utf8'); const result = await f.cli(['doctor']);
    expect(result.envelope).toMatchObject({ ok: true, data: { healthy: true, checks: expect.arrayContaining([expect.objectContaining({ id: 'server-health', status: 'pass' }), expect.objectContaining({ id: 'runtime-token', status: 'pass' }), expect.objectContaining({ id: 'runtime-descriptor', status: 'pass' })]) } });
    for (const forbidden of [project.root, project.projectHash, token, 'private-copy-do-not-share']) expect(result.stdout + result.stderr).not.toContain(forbidden);
  } finally { await stopServer(project); }
});

it('reports unsafe token permissions without fixing or printing the file', async () => {
  const f = await fixture(); await f.cli(['init']); const project = openProject(f.project, { runtimeRoot: f.runtime });
  const directory = join(f.runtime, project.projectHash); await mkdir(directory, { mode: 0o700, recursive: true });
  await writeFile(join(directory, 'cli-token'), 'secret-token-do-not-share', { mode: 0o644 });
  const result = await f.cli(['doctor']);
  expect(result.envelope, result.stdout).toMatchObject({ ok: false, error: { code: 'DOCTOR_FAILED', details: { healthy: false, checks: expect.arrayContaining([expect.objectContaining({ id: 'runtime-token', status: 'fail', code: 'UNSAFE_RUNTIME_PERMISSIONS' })]) } } });
  expect(result.stdout + result.stderr).not.toContain('secret-token-do-not-share');
  await chmod(join(directory, 'cli-token'), 0o600);
});

it.each([{}, { schemaVersion: 1, host: '0.0.0.0', port: 1234, pid: 1234, startedAt: '2026-01-01T00:00:00Z', instanceId: 'secret-browser-token' }])('keeps malformed runtime evidence intact and redacts unsafe descriptor fields', async descriptor => {
  const f = await fixture(); await f.cli(['init']); const project = openProject(f.project, { runtimeRoot: f.runtime });
  const directory = join(f.runtime, project.projectHash); await mkdir(directory, { mode: 0o700, recursive: true });
  const path = join(directory, 'server.json'); await writeFile(path, JSON.stringify({ ...descriptor, projectHash: project.projectHash, hiddenPath: f.project, privateText: 'private-copy' }), { mode: 0o600 });
  const before = await readFile(path); const result = await f.cli(['doctor']);
  expect(result.envelope).toMatchObject({ ok: false, error: { code: 'DOCTOR_FAILED' } }); expect(await readFile(path)).toEqual(before);
  for (const forbidden of [f.project, project.projectHash, 'secret-browser-token', 'private-copy']) expect(result.stdout + result.stderr).not.toContain(forbidden);
});

it('reads a newer canonical schema as an upgrade-required read-only check', async () => {
  const f = await fixture(); await f.cli(['init']); const task = await f.cli(['task', 'create'], { schemaVersion: 1, name: 'private' });
  const path = join(f.project, '.designcanvas/tasks', task.envelope.data.taskId, 'task.json'); const value = JSON.parse(await readFile(path, 'utf8')); value.schemaVersion = 2;
  await writeFile(path, JSON.stringify(value)); const before = await readFile(path); const result = await f.cli(['doctor']);
  expect(result.envelope, result.stdout).toMatchObject({ ok: true, data: { checks: expect.arrayContaining([expect.objectContaining({ id: 'canonical-schema', status: 'warn', code: 'SCHEMA_TOO_NEW', readOnly: true })]) } });
  expect((await readFile(path)).equals(before)).toBe(true);
});

it('uses the strict doctor input schema', async () => {
  const f = await fixture(); await f.cli(['init']); expect((await f.cli(['doctor'], { schemaVersion: 1, repair: true })).envelope).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
});
it('does not echo secret or path-shaped input keys in validation diagnostics', async () => {
  const f = await fixture(); await f.cli(['init']); const privateKey = '/private/redaction-token-do-not-share';
  const result = await f.cli(['doctor'], { schemaVersion: 1, [privateKey]: true });
  expect(result.envelope).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } }); expect(result.stdout + result.stderr).not.toContain(privateKey);
});

it('detects a reused or stale PID from authenticated health identity without signalling or deleting evidence', async () => {
  const f = await fixture(); await f.cli(['init']); const project = openProject(f.project, { runtimeRoot: f.runtime }); await startServer(project);
  const path = join(f.runtime, project.projectHash, 'server.json'); const original = await readFile(path);
  try { const descriptor = JSON.parse(original.toString()); descriptor.pid = process.pid; descriptor.startedAt = '2000-01-01T00:00:00.000Z'; await writeFile(path, JSON.stringify(descriptor), { mode: 0o600 }); const before = await readFile(path);
    const result = await f.cli(['doctor']); expect(result.envelope, result.stdout).toMatchObject({ ok: false, error: { code: 'DOCTOR_FAILED', details: { checks: expect.arrayContaining([expect.objectContaining({ id: 'server-health', status: 'fail', code: 'RUNTIME_IDENTITY_MISMATCH' })]) } } });
    expect(await readFile(path)).toEqual(before); expect(process.kill(process.pid, 0)).toBe(true);
  } finally { await writeFile(path, original, { mode: 0o600 }); await stopServer(project); }
});

it('diagnoses an uninitialized project and unsafe canonical symlinks without leaking their targets', async () => {
  const f = await fixture(); const uninitialized = await f.cli(['doctor']); expect(uninitialized.envelope).toMatchObject({ ok: false, error: { code: 'DOCTOR_FAILED' } });
  await f.cli(['init']); const { rename, symlink } = await import('node:fs/promises'); const moved = join(f.root, 'private-canonical'); await rename(join(f.project, '.designcanvas'), moved); await symlink(moved, join(f.project, '.designcanvas'));
  const result = await f.cli(['doctor']); expect(result.envelope).toMatchObject({ ok: false, error: { code: 'DOCTOR_FAILED', details: { checks: expect.arrayContaining([expect.objectContaining({ id: 'storage', status: 'fail', code: 'UNSAFE_STORAGE' })]) } } }); expect(result.stdout + result.stderr).not.toContain(moved);
});
it('does not echo a credential-shaped unknown option in doctor diagnostics', async () => {
  const f = await fixture(); const token = '--private-bearer-token-do-not-share';
  const result = await f.cli(['doctor', token]);
  expect(result.envelope).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } }); expect(result.stdout + result.stderr).not.toContain(token);
});
it.each(['briefObject', 'historyObject', 'snapshot'] as const)('checks retained canonical %s objects, not only active artboards', async kind => {
  const f = await fixture(); await f.cli(['init']); const created = await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Private' }); const taskId = created.envelope.data.taskId;
  await f.cli(['brief', 'set'], { schemaVersion: 1, taskId, baseTaskRevision: 0, brief });
  await f.cli(['snapshot', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 1, name: 'Saved' });
  const task = join(f.project, '.designcanvas/tasks', taskId); const manifest = JSON.parse(await readFile(join(task, 'task.json'), 'utf8'));
  const object = kind === 'snapshot' ? manifest.snapshots[0].manifestObject : manifest[kind]; const path = join(task, 'objects', object);
  const bytes = Buffer.from('private-corrupted-design-do-not-share'); await writeFile(path, bytes);
  const result = await f.cli(['doctor']);
  expect(result.envelope, result.stdout).toMatchObject({ ok: false, error: { code: 'DOCTOR_FAILED', details: { checks: expect.arrayContaining([expect.objectContaining({ id: 'canonical-schema', status: 'fail', code: 'CANONICAL_SCHEMA_INVALID' })]) } } });
  expect(await readFile(path)).toEqual(bytes); for (const forbidden of [f.project, object, bytes.toString()]) expect(result.stdout + result.stderr).not.toContain(forbidden);
});
it('rejects a symlinked runtime root instead of accepting private files reached through it', async () => {
  const f = await fixture(); await f.cli(['init']); const project = openProject(f.project, { runtimeRoot: f.runtime }); const directory = join(f.runtime, project.projectHash);
  await mkdir(directory, { mode: 0o700, recursive: true }); await writeFile(join(directory, 'cli-token'), 'a'.repeat(43), { mode: 0o600 });
  const target = join(f.root, 'private-runtime-target'); await rename(f.runtime, target); await symlink(target, f.runtime);
  const result = await f.cli(['doctor']);
  expect(result.envelope).toMatchObject({ ok: false, error: { code: 'DOCTOR_FAILED', details: { checks: expect.arrayContaining([expect.objectContaining({ id: 'runtime-directory', status: 'fail', code: 'UNSAFE_RUNTIME_PERMISSIONS' }), expect.objectContaining({ id: 'runtime-token', status: 'skip' })]) } } });
  expect(result.stdout + result.stderr).not.toContain(target);
});

async function largeCanonicalFixture() {
  const f = await fixture(); await f.cli(['init']);
  const project = openProject(f.project, { runtimeRoot: f.runtime });
  const task = await createTask(project, { name: 'Large canonical metadata' });
  const artboard = document(); artboard.projectData.largeMetadata = '';
  artboard.projectData.largeMetadata = 'x'.repeat(35_652_146 - Buffer.byteLength(JSON.stringify(artboard)));
  await applyTransaction(project, { schemaVersion: 1, taskId: task.taskId, baseTaskRevision: 0, operations: [{ type: 'variant.create', variantId: randomUUID(), artboards: [artboard] }] });
  const manifest = await readTask(project, task.taskId); const object = manifest.variants[0]!.artboards[0]!.object;
  const path = join(project.root, '.designcanvas/tasks', task.taskId, 'objects', object);
  expect((await stat(path)).size).toBeGreaterThan(32 * 1024 * 1024);
  return { ...f, context: project, taskId: task.taskId, manifest, object, path };
}
it('diagnoses a real committed canonical artboard above 32 MiB without treating a read limit as corruption', async () => {
  const f = await largeCanonicalFixture(); const { path, object } = f;
  const before = await readFile(path); const result = await f.cli(['doctor']);
  expect(result.envelope, result.stdout).toMatchObject({ ok: true, data: { checks: expect.arrayContaining([expect.objectContaining({ id: 'canonical-schema', status: 'pass', code: 'SCHEMA_READABLE' })]) } });
  expect((await readFile(path)).equals(before)).toBe(true);
  expect(result.stdout + result.stderr).not.toContain(f.project); expect(result.stdout + result.stderr).not.toContain(object);
}, 60000);

it('reports an explicit skipped check, not corruption or PASS, when the doctor process lacks diagnostic memory', async () => {
  const f = await largeCanonicalFixture();
  const result = spawnSync(process.execPath, ['--max-old-space-size=96', resolve('packages/cli/dist/bin.js'), 'doctor', '--json'], { cwd: f.project, env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: f.runtime }, encoding: 'utf8', timeout: 30000 });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, data: { checks: expect.arrayContaining([expect.objectContaining({ id: 'canonical-schema', status: 'skip', code: 'CANONICAL_CHECK_LIMIT', readOnly: true })]) } });
  const check = JSON.parse(result.stdout).data.checks.find((item: any) => item.id === 'canonical-schema');
  expect(check.action).toContain('not fully checked'); expect(check.status).not.toBe('pass');
  expect(result.stdout + result.stderr).not.toContain(f.object); expect(result.stdout + result.stderr).not.toContain(f.project);
}, 60000);

it('still rejects a large malformed canonical object, preserving the evidence and redaction', async () => {
  const f = await largeCanonicalFixture(); const bytes = Buffer.from('{"private":"' + 'x'.repeat(33 * 1024 * 1024));
  const object = await putObject(openTask(f.context, f.taskId), bytes); f.manifest.variants[0]!.artboards[0]!.object = object;
  await writeFile(join(f.context.root, '.designcanvas/tasks', f.taskId, 'task.json'), JSON.stringify(f.manifest));
  const result = await f.cli(['doctor']);
  expect(result.envelope, result.stdout).toMatchObject({ ok: false, error: { code: 'DOCTOR_FAILED', details: { checks: expect.arrayContaining([expect.objectContaining({ id: 'canonical-schema', status: 'fail', code: 'CANONICAL_SCHEMA_INVALID' })]) } } });
  expect((await readFile(join(f.context.root, '.designcanvas/tasks', f.taskId, 'objects', object))).equals(bytes)).toBe(true);
  for (const forbidden of [object, f.project, '"private"']) expect(result.stdout + result.stderr).not.toContain(forbidden);
}, 60000);

it('reports missing Orca as optional with a packaged WebKit export backend', async () => {
  const f = await fixture(); await f.cli(['init']); vi.stubEnv('ORCA_CLI_COMMAND', join(f.root, 'missing-orca'));
  const result = await f.cli(['doctor']);
  expect(result.envelope).toMatchObject({ ok: true, data: { checks: expect.arrayContaining([
    expect.objectContaining({ id: 'orca-cli', status: 'skip', code: 'ORCA_UNAVAILABLE' }),
    expect.objectContaining({ id: 'orca-runtime', status: 'skip' }),
    expect.objectContaining({ id: 'orca-export-capability', status: 'skip' }),
    expect.objectContaining({ id: 'webkit-export-capability', status: 'pass', code: 'WEBKIT_RENDERER_INSTALLED' }),
    expect.objectContaining({ id: 'canonical-skill', status: 'pass' }),
    expect.objectContaining({ id: 'claude-skill-link', status: 'pass' }),
    expect.objectContaining({ id: 'comments-sidecar', status: 'pass', code: 'COMMENTS_EMPTY' }),
  ]) } });
  expect(result.stdout + result.stderr).not.toContain(f.root);
});

it('separates an available CLI from an unavailable Orca runtime and redacts host failures', async () => {
  vi.stubEnv('DESIGNCANVAS_EXPORT_BACKEND', 'orca');
  const f = await fixture(); await f.cli(['init']); vi.stubEnv('FAKE_ORCA_MODE', 'dead');
  const result = await f.cli(['doctor']);
  expect(result.envelope).toMatchObject({ ok: false, error: { code: 'DOCTOR_FAILED', details: { checks: expect.arrayContaining([
    expect.objectContaining({ id: 'orca-cli', status: 'pass' }),
    expect.objectContaining({ id: 'orca-runtime', status: 'fail', code: 'ORCA_RUNTIME_UNAVAILABLE' }),
  ]) } } });
  expect(result.stdout + result.stderr).not.toContain('SECRET_FROM_ERROR');
});

it.each(['remote', 'malformed', 'unsupported'])('rejects an unusable %s Orca host without exposing subprocess output', async mode => {
  vi.stubEnv('DESIGNCANVAS_EXPORT_BACKEND', 'orca');
  const f = await fixture(); await f.cli(['init']); vi.stubEnv('FAKE_ORCA_MODE', mode);
  const result = await f.cli(['doctor']);
  expect(result.envelope).toMatchObject({ ok: false, error: { code: 'DOCTOR_FAILED', details: { checks: expect.arrayContaining([
    expect.objectContaining({ id: mode === 'unsupported' ? 'orca-cli' : 'orca-runtime', status: 'fail' }),
  ]) } } });
  expect(result.stdout + result.stderr).not.toContain('SECRET_FROM_ERROR');
});

it('reports a missing canonical skill and its dangling Claude alias without repairing either', async () => {
  const f = await fixture(); await f.cli(['init']);
  await rename(join(f.project, '.agents/skills/designcanvas'), join(f.root, 'kept-skill'));
  const result = await f.cli(['doctor']);
  expect(result.envelope).toMatchObject({ ok: false, error: { details: { checks: expect.arrayContaining([
    expect.objectContaining({ id: 'canonical-skill', status: 'fail' }), expect.objectContaining({ id: 'claude-skill-link', status: 'fail' }),
  ]) } } });
  expect(await readFile(join(f.root, 'kept-skill/SKILL.md'), 'utf8')).toContain('name: design');
});

it.each(['private', 'public', 'symlink', 'parent-symlink'])('checks %s comments sidecar ownership without reading or exposing comment bodies', async mode => {
  const f = await fixture(); await f.cli(['init']); const created = await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Private' });
  const task = join(f.project, '.designcanvas/tasks', created.envelope.data.taskId); const path = join(task, 'comments.json');
  const secret = 'PRIVATE-COMMENT-BODY-DO-NOT-PRINT'; const target = join(f.root, 'private-comment-target');
  await writeFile(target, secret, { mode: 0o600 });
  if (mode === 'symlink') await symlink(target, path);
  else { await writeFile(path, secret, { mode: mode === 'public' ? 0o644 : 0o600 }); }
  if (mode === 'parent-symlink') { await rename(task, join(f.root, 'private-task-target')); await symlink(join(f.root, 'private-task-target'), task); }
  const result = await f.cli(['doctor']); const report = result.envelope.ok ? result.envelope.data : result.envelope.error.details;
  expect(report.checks).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'comments-sidecar', status: mode === 'private' ? 'pass' : 'fail', code: mode === 'private' ? 'COMMENTS_PRIVATE' : 'UNSAFE_COMMENTS_SIDECAR' })]));
  for (const forbidden of [secret, target, f.project]) expect(result.stdout + result.stderr).not.toContain(forbidden);
  expect(await readFile(target, 'utf8')).toBe(secret);
});

it('rejects a named-pipe sidecar promptly without opening it as a readable comments file', async () => {
  const f = await fixture(); await f.cli(['init']); const created = await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Private' });
  const path = join(f.project, '.designcanvas/tasks', created.envelope.data.taskId, 'comments.json');
  expect(spawnSync('mkfifo', ['-m', '600', path]).status).toBe(0);
  const result = spawnSync(process.execPath, [resolve('packages/cli/dist/bin.js'), 'doctor', '--json'], { cwd: f.project, env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: f.runtime }, encoding: 'utf8', timeout: 5000 });
  expect(result.error).toBeUndefined();
  expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { details: { checks: expect.arrayContaining([
    expect.objectContaining({ id: 'comments-sidecar', status: 'fail', code: 'UNSAFE_COMMENTS_SIDECAR' }),
  ]) } } });
});

it('reports unsupported filesystem bridge platforms honestly without claiming export readiness', async () => {
  const f = await fixture(); await f.cli(['init']);
  const bin = resolve('packages/cli/dist/bin.js');
  const source = `Object.defineProperty(process, 'platform', { value: 'linux' }); process.argv = [process.execPath, ${JSON.stringify(bin)}, 'doctor', '--json']; await import(${JSON.stringify('file://' + bin)});`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', source], { cwd: f.project, env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: f.runtime }, encoding: 'utf8' });
  expect(result.status, result.stdout + result.stderr).toBe(1);
  expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { code: 'DOCTOR_FAILED', details: { checks: expect.arrayContaining([expect.objectContaining({ id: 'platform', status: 'fail', code: 'UNSUPPORTED_PLATFORM' }), expect.objectContaining({ id: 'orca-export-capability', status: 'skip', code: 'UNSUPPORTED_PLATFORM' })]) } } });
});


it('recognizes a local folder workspace without requiring Git or a Node package', async () => {
  const f = await fixture(); await f.cli(['init']);
  vi.stubEnv('FAKE_ORCA_CONTEXT_KIND', 'folder'); vi.stubEnv('FAKE_ORCA_PROJECT', f.project);
  const result = await f.cli(['doctor']);
  expect(result.exitCode, result.stdout + result.stderr).toBe(0);
  expect(result.envelope).toMatchObject({ ok: true, data: { checks: expect.arrayContaining([
    expect.objectContaining({ id: 'orca-cli', status: 'pass' }),
    expect.objectContaining({ id: 'orca-runtime', status: 'pass' }),
    expect.objectContaining({ id: 'orca-export-capability', status: 'pass' }),
  ]) } });
  for (const name of ['.git', 'package.json']) await expect(stat(join(f.project, name))).rejects.toMatchObject({ code: 'ENOENT' });
  expect(result.stdout + result.stderr).not.toContain(f.project);
});
