import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, realpath, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { openProject } from '@designcanvas/core';
import { fixture, artboard } from './cli-fixture.js';
import { assetOperation, png } from '../../../test/fixtures/assets.js';
import { createHash } from 'node:crypto';

it('completes single then shared-asset batch PDFs through the compiled daemon and remains healthy', async () => {
  const f = await fixture(); const temporary = join(f.root, 'tmp'); await mkdir(temporary);
  const env = { ...process.env, TMPDIR: temporary, DESIGNCANVAS_RUNTIME_ROOT: f.runtime, DESIGNCANVAS_EXPORT_BACKEND: 'orca', ORCA_CLI_COMMAND: resolve('packages/cli/test/fixtures/fake-orca.mjs'), FAKE_ORCA_MODE: 'export-fetch-assets', FAKE_ORCA_PROJECT: f.project, FAKE_ORCA_LOG: join(f.root, 'orca') };
  vi.stubEnv('TMPDIR', temporary);
  let child: ReturnType<typeof spawn> | undefined;
  try {
    expect((await f.cli(['init'])).exitCode).toBe(0);
    const taskId = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Shared synthetic images' })).envelope.data.taskId;
    expect((await f.cli(['transaction', 'apply'], { schemaVersion: 1, taskId, baseTaskRevision: 0, operations: [assetOperation()] })).exitCode).toBe(0);
    const variantId = (await f.cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 1 })).envelope.data.id;
    const sha = createHash('sha256').update(png).digest('hex');
    const created = await f.cli(['artboard', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 2, variantId, artboards: ['One', 'Two'].map(name => ({ ...artboard(name), width: 40, height: 30, html: `<img src="/assets/${sha}">` })) });
    const ids = created.envelope.data.results.map((item: { data: { artboardId: string } }) => item.data.artboardId);
    child = spawn(process.execPath, [resolve('packages/cli/dist/bin.js'), '__serve', f.project], { env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    const daemon = child; let stderr = ''; daemon.stderr!.on('data', part => { stderr += String(part); });
    await Promise.race([once(daemon, 'message'), once(daemon, 'exit').then(() => { throw Error('Synthetic daemon exited before ready'); })]);
    const context = openProject(f.project, { runtimeRoot: f.runtime }); const runtime = join(f.runtime, context.projectHash);
    const descriptor = JSON.parse(await readFile(join(runtime, 'server.json'), 'utf8')) as { port: number };
    const token = await readFile(join(runtime, 'cli-token'), 'utf8'); const origin = `http://127.0.0.1:${descriptor.port}`;
    const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };
    const directory = await realpath(f.root); const first = join(directory, 'single'); const second = join(directory, 'batch');
    await mkdir(first, { mode: 0o700 }); await mkdir(second, { mode: 0o700 });
    const command = async (outputDirectory: string, artboardIds: string[]) => {
      try { const response = await fetch(origin + '/internal/command', { method: 'POST', headers, body: JSON.stringify({ command: 'export pdf', input: { schemaVersion: 1, taskId, outputDirectory, artboardIds } }), signal: AbortSignal.timeout(process.env.CI ? 30_000 : 20_000) }); return await response.json(); }
      catch { return { transportFailed: true, fatalHandleError: /ERR_OUT_OF_RANGE|EBADF/.test(stderr) }; }
    };
    const single = await command(first, [ids[0]]); expect(single).toMatchObject({ ok: true, data: { results: [{ ok: true }] } });
    const batch = await command(second, ids); expect(batch).toMatchObject({ ok: true, data: { taskRevision: 4, results: [{ ok: true }, { ok: true }] } });
    expect((await PDFDocument.load(await readFile(join(first, 'export.pdf')))).getPageCount()).toBe(1);
    const document = await PDFDocument.load(await readFile(join(second, 'export.pdf'))); expect(document.getPages().map(page => page.getSize())).toEqual([{ width: 40, height: 30 }, { width: 40, height: 30 }]);
    expect(JSON.parse(await readFile(join(second, 'manifest.json'), 'utf8'))).toEqual(batch.data);
    expect((await readFile(join(f.root, 'orca.assets'), 'utf8')).trim().split('\n')).toHaveLength(3);
    const originalPdf = await readFile(join(first, 'export.pdf'));
    const collision = await command(first, ids);
    expect(collision).toMatchObject({ ok: false, error: { code: 'PARTIAL_FAILURE', details: { results: [{ ok: false, error: { code: 'DESTINATION_EXISTS' } }, { ok: false, error: { code: 'DESTINATION_EXISTS' } }] } } });
    expect(await readFile(join(first, 'export.pdf'))).toEqual(originalPdf);
    expect((await fetch(origin + '/health', { headers })).status).toBe(200); expect(daemon.exitCode).toBeNull();
    expect((await readdir(temporary)).filter(name => name.startsWith('.designcanvas-export-'))).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
    if (child && child.exitCode === null && child.signalCode === null) { const exited = once(child, 'exit'); child.kill('SIGTERM'); const timer = setTimeout(() => child?.kill('SIGKILL'), 3000); await exited; clearTimeout(timer); }
  }
}, process.env.CI ? 120_000 : 45_000);
