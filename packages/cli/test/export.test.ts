import { readFile, writeFile, realpath, symlink, readdir, chmod } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { exportFixture } from './fixtures/export-artboards.js';
import { interceptPublisherBridge } from './fixtures/publisher-bridge.js';
import { openProject } from '@designcanvas/core';
import { exportPng } from '../src/export/png.js';
import { startServer, stopServer } from '../../server/src/index.js';

const exportTimeout = process.env.CI ? 90_000 : 30_000;

it.each([[1, 800, 600], [2, 1600, 1200], [3, 2400, 1800]])('exports scale %ix at %ix%i from refreshed canonical projections', async (scale, width, height) => {
  const f = await exportFixture();
  const manifest = join(f.project, '.designcanvas/tasks', f.taskId, 'task.json');
  const before = await readFile(manifest);
  await writeFile(join(f.project, '.designcanvas/tasks', f.taskId, 'projections', `${f.boards[0].id}.dc.html`), '<script>evil()</script>');
  const output = join(f.root, 'export');
  const result = await f.cli(['export', 'png'], { schemaVersion: 1, taskId: f.taskId, artboardIds: [f.boards[0].id], outputDirectory: output, scale });
  expect(result.envelope).toMatchObject({ ok: true, data: { taskRevision: 3, results: [{ ok: true, taskRevision: 3, artboardRevision: 1, logicalSize: { width: 800, height: 600 }, pixelSize: { width, height } }] } });
  const png = await readFile(join(output, `${f.boards[0].id}.png`));
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([width, height]);
  expect(JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8')).results[0].taskRevision).toBe(3);
  expect(await readFile(manifest)).toEqual(before);
  expect(result.stdout.trim().split('\n')).toHaveLength(1);
}, exportTimeout);

it('reports ordered partial output and preserves successful files', async () => {
  const f = await exportFixture(); const outputDirectory = join(f.root, 'exports');
  const first = await f.cli(['export', 'png'], { schemaVersion: 1, taskId: f.taskId, artboardIds: [f.boards[0].id], outputDirectory });
  expect(first.envelope.ok).toBe(true);
  const result = await f.cli(['export', 'png'], { schemaVersion: 1, taskId: f.taskId, outputDirectory });
  expect(result.envelope).toMatchObject({ ok: false, error: { code: 'PARTIAL_FAILURE', details: { results: [{ ok: false }, { ok: true }] } } });
  expect((await readFile(join(outputDirectory, `${f.boards[1].id}.png`))).length).toBeGreaterThan(100);
}, exportTimeout);

it('reports the publisher rollback outcome after output permissions change during a batch', async () => {
  const f = await exportFixture(); const outputDirectory = join(f.root, 'rollback');
  const project = openProject(f.project, { runtimeRoot: f.runtime });
  const firstArtifact = `${f.boards[0].id}.png`;
  vi.stubEnv('DESIGNCANVAS_EXPORT_BACKEND', 'orca');
  vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs'));
  vi.stubEnv('FAKE_ORCA_PROJECT', f.project);
  vi.stubEnv('FAKE_ORCA_LOG', join(f.root, 'rollback-orca'));
  vi.stubEnv('FAKE_ORCA_MODE', 'export');
  const bridge = interceptPublisherBridge(async (operation, forward) => {
    const result = await forward();
    if (operation.op === 'link' && operation.destination === firstArtifact) await chmod(outputDirectory, 0o777);
    return result;
  });
  try {
    const exporting = exportPng(project, { taskId: f.taskId, outputDirectory, scale: 1 });
    await expect(exporting).rejects.toMatchObject({
      code: 'UNSAFE_PATH',
      details: {
        rolledBack: true,
        results: f.boards.map((board: { id: string }) => ({ artboardId: board.id, ok: false, destination: '' })),
      },
    });
    await expect(exporting).rejects.not.toHaveProperty('details.manifest');
    expect(await readdir(outputDirectory)).toEqual([]);
  } finally {
    bridge.mockRestore();
    vi.unstubAllEnvs();
  }
}, exportTimeout);

it('rejects invalid scale without creating exports', async () => {
  const f = await exportFixture();
  expect((await f.cli(['export', 'png'], { schemaVersion: 1, taskId: f.taskId, scale: 4, outputDirectory: join(f.root, 'bad') })).envelope).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
});

it('isolates a missing canonical asset between successful artboards', async () => {
  const f = await exportFixture();
  const variant = (await f.cli(['variant', 'create'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 3 })).envelope.data;
  const created = await f.cli(['artboard', 'create'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 4, variantId: variant.id, artboards: [{ name: 'Missing asset', semanticSlot: 'bad', width: 100, height: 100, html: `<img src='/assets/${'a'.repeat(64)}'>` }] });
  const bad = created.envelope.data.results[0].data.artboardId;
  const outputDirectory = join(f.root, 'isolated');
  const result = await f.cli(['export', 'png'], { schemaVersion: 1, taskId: f.taskId, artboardIds: [f.boards[0].id, bad, f.boards[1].id], outputDirectory });
  expect(result.envelope, result.stdout).toMatchObject({ ok: false, error: { code: 'PARTIAL_FAILURE', details: { results: [{ ok: true }, { ok: false, error: { code: 'OBJECT_NOT_FOUND' } }, { ok: true }] } } });
  expect(JSON.parse(await readFile(join(outputDirectory, 'manifest.json'), 'utf8')).results.map((r: any) => r.ok)).toEqual([true, false, true]);
}, exportTimeout);

it('rejects output symlinks without following them', async () => {
  const f = await exportFixture();
  const link = join(f.root, 'linked'); await symlink(f.project, link);
  const result = await f.cli(['export', 'png'], { schemaVersion: 1, taskId: f.taskId, outputDirectory: link });
  expect(result.envelope).toMatchObject({ ok: false, error: { code: 'UNSAFE_PATH' } });
});

it('isolates canonical destinations using real filesystem case semantics before creating directories', async () => {
  const f = await exportFixture();
  const canonical = join(f.project, '.designcanvas');
  const before = await readdir(canonical, { recursive: true });
  const uppercase = join(f.project, '.DESIGNCANVAS');
  let alias: string | undefined;
  try { alias = await realpath(uppercase); }
  catch (error) { if (!(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error; }
  if (alias === undefined) {
    // A case-sensitive volume has a distinct directory, so lowercasing would reject
    // a legitimate destination. Exercise that volume's actual behavior as well.
    const result = await f.cli(['export', 'png'], { schemaVersion: 1, taskId: f.taskId, outputDirectory: join(uppercase, 'review-export') });
    expect(result.envelope, result.stdout).toMatchObject({ ok: true });
    expect(await readdir(canonical, { recursive: true })).toEqual(before);
    return;
  }
  expect(alias).toBe(await realpath(canonical));
  for (const suffix of ['review-export', `TASKS/${f.taskId}/OBJECTS/review-export`]) {
    const result = await f.cli(['export', 'png'], { schemaVersion: 1, taskId: f.taskId, outputDirectory: join(f.project, '.DESIGNCANVAS', suffix) });
    expect(result.envelope, result.stdout).toMatchObject({ ok: false, error: { code: 'UNSAFE_PATH' } });
  }
  expect(await readdir(canonical, { recursive: true })).toEqual(before);
});

it('retains a revision-tagged manifest around unrepresentable artboard pixels', async () => {
  const f = await exportFixture();
  const variant = (await f.cli(['variant', 'create'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 3 })).envelope.data;
  const created = await f.cli(['artboard', 'create'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 4, variantId: variant.id, artboards: [{ name: 'Unrepresentable', semanticSlot: 'oversized', width: 1e308, height: 100, html: '<div>Too large</div>' }] });
  expect(created.envelope.ok, created.stdout).toBe(true);
  const bad = created.envelope.data.results[0].data.artboardId;
  const outputDirectory = join(f.root, 'unrepresentable');
  const result = await f.cli(['export', 'png'], { schemaVersion: 1, taskId: f.taskId, artboardIds: [f.boards[0].id, bad, f.boards[1].id], scale: 3, outputDirectory });
  expect(result.envelope, result.stdout).toMatchObject({ ok: false, error: { code: 'PARTIAL_FAILURE', details: { results: [{ ok: true }, { ok: false, artboardId: bad, taskRevision: 5, artboardRevision: 1, error: { code: 'INVALID_DIMENSIONS' } }, { ok: true }] } } });
  const manifest = JSON.parse(await readFile(join(outputDirectory, 'manifest.json'), 'utf8'));
  expect(manifest.results.map((r: any) => r.ok)).toEqual([true, false, true]);
  expect(manifest.results[1].pixelSize ?? null).toBeNull();
  expect((await readFile(join(outputDirectory, `${f.boards[1].id}.png`))).readUInt32BE(16)).toBe(1170);
}, exportTimeout);

it('does not interpret plain design text as an asset reference', async () => {
  const f = await exportFixture();
  await f.cli(['artboard', 'replace'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 3, artboard: { id: f.boards[0].id, name: 'Documentation', semanticSlot: 'desktop', width: 800, height: 600, html: `<p>Example asset path: /assets/${'b'.repeat(64)}</p>` } });
  const result = await f.cli(['export', 'png'], { schemaVersion: 1, taskId: f.taskId, artboardIds: [f.boards[0].id], outputDirectory: join(f.root, 'text') });
  expect(result.envelope, result.stdout).toMatchObject({ ok: true, data: { results: [{ ok: true }] } });
}, exportTimeout);

it.each(['not json', '{}', '{"schemaVersion":1,"taskId":"private-secret"}'])('keeps malformed export requests machine-clean without publishing output (%s)', async input => {
  const f = await exportFixture(); const before = await readdir(f.root, { recursive: true });
  const result = spawnSync(process.execPath, [resolve('packages/cli/dist/bin.js'), 'export', 'png', '--json', '--input', '-'], { cwd: f.project, env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: f.runtime }, input, encoding: 'utf8' });
  expect(result.status).toBe(1); expect(result.stdout.trim().split('\n')).toHaveLength(1);
  expect(JSON.parse(result.stdout)).toMatchObject({ schemaVersion: 1, ok: false, error: { code: input === 'not json' ? 'INVALID_JSON' : 'INVALID_INPUT' } });
  expect(result.stdout + result.stderr).not.toContain('private-secret');
  expect(await readdir(f.root, { recursive: true })).toEqual(before);
});

it('exports PDF through the online command route with a clean CLI envelope', async () => {
  const f = await exportFixture(); const project = openProject(f.project, { runtimeRoot: f.runtime });
  // The online command executes in this server process, not the CLI child
  // whose environment is already set by exportFixture.
  vi.stubEnv('DESIGNCANVAS_EXPORT_BACKEND', 'orca'); vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs')); vi.stubEnv('FAKE_ORCA_PROJECT', f.project); vi.stubEnv('FAKE_ORCA_LOG', join(f.root, 'server-orca')); vi.stubEnv('FAKE_ORCA_MODE', 'export');
  try {
    await startServer(project);
    const outputDirectory = join(f.root, 'online-pdf');
    const result = await f.cli(['export', 'pdf'], { schemaVersion: 1, taskId: f.taskId, outputDirectory });
    expect(result.envelope, result.stdout).toMatchObject({ ok: true, data: { format: 'pdf', scale: 2, results: [{ ok: true, pixelSize: { width: 1600, height: 1200 } }, { ok: true, pixelSize: { width: 780, height: 1688 } }] } });
    expect((await readFile(join(outputDirectory, 'export.pdf'))).subarray(0, 5).toString()).toBe('%PDF-');
    expect(result.stdout.trim().split('\n')).toHaveLength(1);
  } finally { try { await stopServer(project); } finally { vi.unstubAllEnvs(); } }
}, exportTimeout);

it('accepts named Save As and explicit replacement in compiled offline commands', async () => {
 const f = await exportFixture(); const outputDirectory = join(await realpath(f.root), 'named'); const input = { schemaVersion: 1, taskId: f.taskId, outputDirectory, exportName: 'Review', overwrite: false };
 const first = await f.cli(['export', 'png'], input); expect(first.envelope, first.stdout).toMatchObject({ ok: true, data: { manifest: join(outputDirectory, 'Review.png.manifest.json') } });
 const collision = await f.cli(['export', 'png'], input); expect(collision.envelope).toMatchObject({ ok: false, error: { code: 'PARTIAL_FAILURE', details: { conflicts: expect.arrayContaining([`Review-${f.boards[0].id}.png`, 'Review.png.manifest.json']) } } });
 const replacement = await f.cli(['export', 'png'], { ...input, overwrite: true }); expect(replacement.envelope, replacement.stdout).toMatchObject({ ok: true, data: { results: [{ ok: true }, { ok: true }] } });
 expect(JSON.parse(await readFile(join(outputDirectory, 'Review.png.manifest.json'), 'utf8')).results.map((row: any) => row.destination)).toEqual(f.boards.map((board: any) => join(outputDirectory, `Review-${board.id}.png`)));
 for (const reply of [first, collision, replacement]) { expect(reply.stdout.trim().split('\n')).toHaveLength(1); expect(reply.stdout + reply.stderr).not.toMatch(/csrf|127\.0\.0\.1|sessionToken|\/e\//); }
}, exportTimeout);
it.each(['../escape', ' untrimmed', 'x'.repeat(201)])('rejects malformed named export in the compiled boundary (%s)', async exportName => {
 const f = await exportFixture(); const outputDirectory = join(f.root, 'invalid');
 const reply = await f.cli(['export', 'pdf'], { schemaVersion: 1, taskId: f.taskId, outputDirectory, exportName, overwrite: true });
 expect(reply.envelope).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } }); expect(existsSync(outputDirectory)).toBe(false);
});
it('carries explicit names and overwrite through the authenticated online export route', async () => {
 const f = await exportFixture(); const project = openProject(f.project, { runtimeRoot: f.runtime });
 vi.stubEnv('DESIGNCANVAS_EXPORT_BACKEND', 'orca'); vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs')); vi.stubEnv('FAKE_ORCA_PROJECT', f.project); vi.stubEnv('FAKE_ORCA_LOG', join(f.root, 'online-orca')); vi.stubEnv('FAKE_ORCA_MODE', 'export');
 try {
  await startServer(project); const outputDirectory = join(await realpath(f.root), 'online-named'); const input = { schemaVersion: 1, taskId: f.taskId, outputDirectory, exportName: 'Online' };
  const first = await f.cli(['export', 'pdf'], input); expect(first.envelope, first.stdout).toMatchObject({ ok: true, data: { manifest: join(outputDirectory, 'Online.pdf.manifest.json') } });
  const again = await f.cli(['export', 'pdf'], { ...input, overwrite: true }); expect(again.envelope, again.stdout).toMatchObject({ ok: true, data: { results: [{ destination: join(outputDirectory, 'Online.pdf'), ok: true }, { ok: true }] } });
  expect(again.stdout.trim().split('\n')).toHaveLength(1); expect(again.stdout + again.stderr).not.toMatch(/csrf|127\.0\.0\.1|sessionToken|\/e\//);
 } finally { await stopServer(project); vi.unstubAllEnvs(); }
}, exportTimeout);
