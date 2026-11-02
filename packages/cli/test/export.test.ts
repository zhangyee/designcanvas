import { readFile, writeFile, mkdir, realpath, symlink, readdir, chmod } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { existsSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { exportFixture } from './fixtures/export-artboards.js';
import { openProject } from '@designcanvas/core';
import { startServer, stopServer } from '../../server/src/index.js';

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
}, 30000);

it('reports ordered partial output and preserves successful files', async () => {
  const f = await exportFixture(); const outputDirectory = join(f.root, 'exports');
  const first = await f.cli(['export', 'png'], { schemaVersion: 1, taskId: f.taskId, artboardIds: [f.boards[0].id], outputDirectory });
  expect(first.envelope.ok).toBe(true);
  const result = await f.cli(['export', 'png'], { schemaVersion: 1, taskId: f.taskId, outputDirectory });
  expect(result.envelope).toMatchObject({ ok: false, error: { code: 'PARTIAL_FAILURE', details: { results: [{ ok: false }, { ok: true }] } } });
  expect((await readFile(join(outputDirectory, `${f.boards[1].id}.png`))).length).toBeGreaterThan(100);
}, 30000);

it('reports the native rollback outcome after output permissions change during a batch', async () => {
  const f = await exportFixture(); const outputDirectory = join(f.root, 'rollback');
  const exporting = f.cli(['export', 'png'], { schemaVersion: 1, taskId: f.taskId, outputDirectory });
  let changed = false;
  for (let attempt = 0; attempt < 5000; attempt++) {
    if (existsSync(join(outputDirectory, `${f.boards[0].id}.png`))) {
      await chmod(outputDirectory, 0o777); changed = true; break;
    }
    await delay(1);
  }
  const result = await exporting;
  expect(changed).toBe(true);
  expect(result.envelope, result.stdout).toMatchObject({ ok: false, error: { code: 'UNSAFE_PATH', details: { rolledBack: true, results: [{ artboardId: f.boards[0].id, ok: false, destination: '' }, { artboardId: f.boards[1].id, ok: false, destination: '' }] } } });
  expect(result.envelope.error.details.manifest).toBeUndefined();
  expect(await readdir(outputDirectory)).toEqual([]);
  expect(result.stdout.trim().split('\n')).toHaveLength(1);
}, 30000);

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
}, 30000);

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
}, 30000);

it('does not interpret plain design text as an asset reference', async () => {
  const f = await exportFixture();
  await f.cli(['artboard', 'replace'], { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 3, artboard: { id: f.boards[0].id, name: 'Documentation', semanticSlot: 'desktop', width: 800, height: 600, html: `<p>Example asset path: /assets/${'b'.repeat(64)}</p>` } });
  const result = await f.cli(['export', 'png'], { schemaVersion: 1, taskId: f.taskId, artboardIds: [f.boards[0].id], outputDirectory: join(f.root, 'text') });
  expect(result.envelope, result.stdout).toMatchObject({ ok: true, data: { results: [{ ok: true }] } });
}, 30000);

it('keeps helper stdout JSON across malformed requests and blocks real remote image traffic', async () => {
  const f = await exportFixture();
  let hits = 0; const server = createServer((_req, res) => { hits++; res.end('unexpected'); });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  try {
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('No address');
    const id = randomUUID(); const inputRoot = await realpath(f.root);
    await writeFile(join(inputRoot, `${id}.dc.html`), `<body><img src='http://127.0.0.1:${address.port}/image'><script>fetch('http://127.0.0.1:${address.port}/script')</script></body>`);
    const outputDirectory = join(inputRoot, 'protocol'); await mkdir(outputDirectory);
    const request = { schemaVersion: 1, taskId: f.taskId, taskRevision: 3, inputRoot, canonicalRoot: join(await realpath(f.project), '.designcanvas'), outputDirectory, format: 'png', scale: 1, timeoutMs: 2000, assets: {}, artboards: [{ artboardId: id, artboardRevision: 1, projection: `${id}.dc.html`, width: 80, height: 60 }] };
    const helper = ['packages/native-exporter/.build/debug/designcanvas-exporter', 'packages/native-exporter/.build/out/Products/Debug/designcanvas-exporter'].map(path => resolve(path)).find(path => existsSync(path));
    if (!helper) throw new Error('Build the native exporter before running export integration tests');
    const child = spawn(helper, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = ''; child.stdout.on('data', chunk => { stdout += String(chunk); }); child.stderr.resume();
    child.stdin.end(`not json\n{}\n${JSON.stringify({ ...request, artboards: [{ ...request.artboards[0], width: 1e308 }], scale: 3 })}\n${JSON.stringify(request)}\n`);
    const code = await new Promise<number | null>((done, reject) => { child.on('error', reject); child.on('close', done); });
    expect(code).toBe(0);
    const lines = stdout.trim().split('\n').map(line => JSON.parse(line));
    expect(lines).toHaveLength(4);
    expect(lines[0].error.code).toBe('INVALID_INPUT'); expect(lines[1].error.code).toBe('INVALID_INPUT');
    expect(lines[2].error).toBeUndefined();
    expect(lines[2].results[0]).toMatchObject({ ok: false, error: { code: 'INVALID_DIMENSIONS' } });
    expect(lines[3].results[0].ok).toBe(false);
    expect(hits).toBe(0);
  } finally { await new Promise<void>(done => server.close(() => done())); }
}, 30000);

it('exports PDF through the online command route with a clean CLI envelope', async () => {
  const f = await exportFixture(); const project = openProject(f.project, { runtimeRoot: f.runtime });
  // The online command executes in this server process, not the CLI child
  // whose environment is already set by exportFixture.
  vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs')); vi.stubEnv('FAKE_ORCA_PROJECT', f.project); vi.stubEnv('FAKE_ORCA_LOG', join(f.root, 'server-orca')); vi.stubEnv('FAKE_ORCA_MODE', 'export');
  try {
    await startServer(project);
    const outputDirectory = join(f.root, 'online-pdf');
    const result = await f.cli(['export', 'pdf'], { schemaVersion: 1, taskId: f.taskId, outputDirectory });
    expect(result.envelope, result.stdout).toMatchObject({ ok: true, data: { format: 'pdf', scale: 2, results: [{ ok: true, pixelSize: { width: 1600, height: 1200 } }, { ok: true, pixelSize: { width: 780, height: 1688 } }] } });
    expect((await readFile(join(outputDirectory, 'export.pdf'))).subarray(0, 5).toString()).toBe('%PDF-');
    expect(result.stdout.trim().split('\n')).toHaveLength(1);
  } finally { try { await stopServer(project); } finally { vi.unstubAllEnvs(); } }
}, 30000);
