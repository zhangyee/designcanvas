import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { openProject } from '@designcanvas/core';
import { exportFixture } from './fixtures/export-artboards.js';
import { PDFDocument } from 'pdf-lib';
import { exportPdf } from '../src/export/pdf.js';
import { exportPng } from '../src/export/png.js';
import { startStagingServer } from '../src/export/staging-server.js';
import { orcaJson } from '../src/hosts/orca.js';
import { captureArtboard, createExportTab, closeExportTab } from '../src/export/orca-capture.js';

const roots: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function setup() { const root = await mkdtemp(join(tmpdir(), 'designcanvas-export-test-')); roots.push(root); return root; }
async function fake() {
  const root = await setup(); const log = join(root, 'calls');
  vi.stubEnv('DESIGNCANVAS_EXPORT_BACKEND', 'orca'); vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs'));
  vi.stubEnv('FAKE_ORCA_LOG', log); vi.stubEnv('FAKE_ORCA_PROJECT', root); vi.stubEnv('FAKE_ORCA_MODE', 'export');
  return { root, log };
}
it('serves only token-gated passive staged files with a restrictive CSP', async () => {
  const root = await setup(); const id = randomUUID(); const sha = 'a'.repeat(64); const token = randomBytes(32).toString('base64url');
  const png = await readFile(resolve('packages/cli/test/fixtures/screenshot-400x300.png'));
  await writeFile(join(root, `${id}.dc.html`), `<p>Example /assets/${sha}</p><img src="/assets/${sha}"><style>body { background: url('/assets/${sha}'); } p::after { content: '/assets/${sha}'; }</style>`, { mode: 0o600 });
  await writeFile(join(root, sha), png, { mode: 0o600 });
  await writeFile(join(root, 'secret.txt'), 'private', { mode: 0o600 });
  const symlinkId = randomUUID(); await symlink(join(root, 'secret.txt'), join(root, `${symlinkId}.dc.html`));
  const server = await startStagingServer({ root, token });
  try {
    const response = await fetch(`${server.prefix}/${id}.dc.html`);
    expect(response.status).toBe(200); expect(response.headers.get('content-security-policy')).toContain("script-src 'none'; connect-src 'none'");
    const html = (await response.text()).replaceAll(token, 'REDACTED'); expect(html).toContain(`/e/REDACTED/assets/${sha}`);
    expect(html).toContain(`<p>Example /assets/${sha}</p>`); expect(html).toMatch(new RegExp(`content:[\\s]*["']/assets/${sha}["']`));
    const asset = await fetch(`${server.prefix}/assets/${sha}`); expect(asset.headers.get('content-type')).toBe('image/png'); expect(Buffer.from(await asset.arrayBuffer())).toEqual(png);
    for (const path of [`/${symlinkId}.dc.html`, '/secret.txt', '/assets/', '/../secret.txt', '/%2e%2e%2fsecret.txt', '/assets/' + 'b'.repeat(64)]) expect((await fetch(`${server.prefix}${path}`)).status).toBe(404);
    expect((await fetch(server.prefix.replace(token, 'wrong') + `/${id}.dc.html`)).status).toBe(404);
    expect((await fetch(`${server.prefix}/${id}.dc.html`, { method: 'POST' })).status).toBe(405);
  } finally { await server.close(); }
  await expect(fetch(`${server.prefix}/${id}.dc.html`)).rejects.toThrow();
});
it('refuses a symlinked or non-private staging root', async () => {
  const root = await setup(); const link = root + '-link'; await symlink(root, link);
  try { await expect(startStagingServer({ root: link, token: 'a'.repeat(43) })).rejects.toMatchObject({ code: 'UNSAFE_PATH' }); } finally { await rm(link); }
  await chmod(root, 0o777); await expect(startStagingServer({ root, token: 'a'.repeat(43) })).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
});
it.each([1, 2, 3] as const)('captures the requested %ix pixels and closes only the created export tab', async scale => {
  const f = await fake(); const pageId = await createExportTab(f.root); const token = 'one-time-credential';
  const bytes = await captureArtboard({ pageId, worktree: f.root, pageUrl: `http://127.0.0.1:54321/e/${token}/board.dc.html`, width: 400, height: 300, scale });
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([400 * scale, 300 * scale]);
  await closeExportTab(pageId, f.root);
  const calls = await readFile(f.log, 'utf8'); expect(calls).not.toContain(token); expect(await readFile(f.log + '.state', 'utf8')).not.toContain(token);
  const commands = calls.trim().split('\n').map(line => JSON.parse(line) as string[]);
  expect(commands.filter(args => !args.includes('--help') && ['goto', 'viewport', 'wait', 'full-screenshot'].includes(args[0]!)).map(args => args[0])).toEqual(['goto', 'viewport', 'wait', 'full-screenshot', 'goto', 'viewport', 'wait', 'full-screenshot']);
  const wait = commands.find(args => args[0] === 'wait' && !args.includes('--help'))!;
  expect(wait).toContain('--fn'); expect(wait).not.toContain('--load');
  expect(wait[wait.indexOf('--fn') + 1]).toContain('document.readyState');
  expect(wait[wait.indexOf('--fn') + 1]).toContain('naturalWidth');
  expect(wait[wait.indexOf('--fn') + 1]).toContain('document.fonts');
  expect(commands.find(args => args[0] === 'viewport' && !args.includes('--help'))).toEqual(expect.arrayContaining(['--width', '400', '--height', '300', '--scale', String(scale), '--page', pageId]));
  expect(commands.filter(args => args[0] === 'tab' && args[1] === 'close' && !args.includes('--help'))).toEqual([expect.arrayContaining(['--page', pageId])]);
});
it.each([[0, 300, 1, 'INVALID_DIMENSIONS'], [400.5, 300, 1, 'INVALID_DIMENSIONS'], [4000, 4000, 3, 'EXPORT_TOO_LARGE']] as const)('rejects invalid capture dimensions before invoking Orca', async (width, height, scale, code) => {
  const f = await fake(); await expect(captureArtboard({ pageId: 'page', worktree: f.root, pageUrl: 'http://127.0.0.1:1/e/secret/a', width, height, scale })).rejects.toMatchObject({ code });
  await expect(readFile(f.log)).rejects.toMatchObject({ code: 'ENOENT' });
});
it('rejects screenshot dimension mismatch and unsupported screenshot payloads without leaking output', async () => {
  const f = await fake(); vi.stubEnv('FAKE_ORCA_MODE', 'export-mismatch');
  await expect(captureArtboard({ pageId: 'page-1', worktree: f.root, pageUrl: 'http://127.0.0.1:1/e/secret/a', width: 400, height: 300, scale: 1 })).rejects.toMatchObject({ code: 'CAPTURE_DIMENSIONS_MISMATCH' });
  vi.stubEnv('FAKE_ORCA_MODE', 'export-unsupported');
  await expect(captureArtboard({ pageId: 'page-1', worktree: f.root, pageUrl: 'http://127.0.0.1:1/e/secret/a', width: 400, height: 300, scale: 1 })).rejects.toMatchObject({ code: 'ORCA_UNSUPPORTED_VERSION' });
});

it('retries one timeout and reports a second timeout as a per-artboard export error', async () => {
  const f = await fake(); vi.stubEnv('FAKE_ORCA_MODE', 'export-retry');
  const input = { pageId: 'page-1', worktree: f.root, pageUrl: 'http://127.0.0.1:1/e/secret/a', width: 400, height: 300, scale: 1 as const };
  expect((await captureArtboard(input)).readUInt32BE(16)).toBe(400);
  let calls = (await readFile(f.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[]);
  expect(calls.filter(args => args[0] === 'goto')).toHaveLength(3);
  vi.stubEnv('FAKE_ORCA_MODE', 'export-timeout');
  await expect(captureArtboard(input)).rejects.toMatchObject({ code: 'EXPORT_TIMEOUT' });
  calls = (await readFile(f.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[]);
  expect(calls.filter(args => args[0] === 'goto')).toHaveLength(5);
});
it('accepts a screenshot above the generic 1 MiB limit while ordinary commands remain bounded', async () => {
  const f = await fake(); vi.stubEnv('FAKE_ORCA_MODE', 'export-large');
  const bytes = await captureArtboard({ pageId: 'page-1', worktree: f.root, pageUrl: 'http://127.0.0.1:1/e/secret/a', width: 400, height: 300, scale: 1 });
  expect(bytes.length).toBeGreaterThan(800000);
  await expect(orcaJson('full-screenshot', ['--page', 'page-1', '--format', 'png'])).rejects.toMatchObject({ code: 'OPEN_FAILED' });
  await expect(orcaJson('full-screenshot', [], { maximumBytes: 256 * 1024 * 1024 + 1 })).rejects.toMatchObject({ code: 'OPEN_FAILED' });
});

it.each(['export-images-pending', 'export-fonts-pending'])('does not capture incomplete resources (%s)', async mode => {
  const f = await fake(); vi.stubEnv('FAKE_ORCA_MODE', mode);
  await expect(captureArtboard({ pageId: 'page-1', worktree: f.root, pageUrl: 'http://127.0.0.1:1/e/secret/a', width: 400, height: 300, scale: 1 })).rejects.toMatchObject({ code: 'EXPORT_TIMEOUT' });
  const calls = (await readFile(f.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[]);
  expect(calls.filter(args => args[0] === 'full-screenshot')).toEqual([]);
});

it('rejects a damaged PNG even when its header dimensions match', async () => {
  const f = await fake(); vi.stubEnv('FAKE_ORCA_MODE', 'export-invalid');
  await expect(captureArtboard({ pageId: 'page-1', worktree: f.root, pageUrl: 'http://127.0.0.1:1/e/secret/a', width: 400, height: 300, scale: 1 })).rejects.toMatchObject({ code: 'INVALID_SCREENSHOT' });
});
it('rejects staging ACL grants even when ordinary permission bits are private', async () => {
  const { execFile } = await import('node:child_process'); const { promisify } = await import('node:util');
  const root = await setup(); const exec = promisify(execFile); await exec('/bin/chmod', ['+a', 'everyone allow read,execute', root]);
  let server: Awaited<ReturnType<typeof startStagingServer>> | undefined;
  try { await expect(startStagingServer({ root, token: 'a'.repeat(43) }).then(value => { server = value; return true; })).rejects.toMatchObject({ code: 'UNSAFE_PATH' }); }
  finally { await server?.close(); }
});

it('publishes revision-tagged Orca PNGs and preserves successes beside conflicts', async () => {
  const f = await exportFixture();
  vi.stubEnv('DESIGNCANVAS_EXPORT_BACKEND', 'orca'); vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs')); vi.stubEnv('FAKE_ORCA_LOG', join(f.root, 'orca')); vi.stubEnv('FAKE_ORCA_PROJECT', f.project); vi.stubEnv('FAKE_ORCA_MODE', 'export');
  const project = openProject(f.project, { runtimeRoot: f.runtime }); const outputDirectory = join(f.root, 'export');
  const first = await exportPng(project, { taskId: f.taskId, outputDirectory, scale: 2, artboardIds: [f.boards[0].id] });
  expect(first.results[0]).toMatchObject({ ok: true, taskRevision: 3, artboardRevision: 1, pixelSize: { width: 1600, height: 1200 } });
  const bytes = await readFile(join(outputDirectory, `${f.boards[0].id}.png`)); expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1600, 1200]);
  const second = await exportPng(project, { taskId: f.taskId, outputDirectory, scale: 1, artboardIds: [f.boards[0].id, f.boards[1].id] });
  expect(second.results).toMatchObject([{ ok: false, error: { code: 'DESTINATION_EXISTS' } }, { ok: true }]); expect(second.manifestError?.code).toBe('MANIFEST_WRITE_FAILED');
  expect(await readFile(join(outputDirectory, `${f.boards[0].id}.png`))).toEqual(bytes);
  const calls = await readFile(join(f.root, 'orca'), 'utf8'); expect(calls).not.toMatch(/\/e\/(?!REDACTED)[A-Za-z0-9_-]+/);
});

it('blocks real script execution and remote asset traffic in staged browser captures', async () => {
  const { createServer } = await import('node:http');
  const { chromium } = await import('@playwright/test');
  const root = await setup(); const id = randomUUID(); let hits = 0;
  const remote = createServer((_request, response) => { hits++; response.end('unexpected'); });
  await new Promise<void>(done => remote.listen(0, '127.0.0.1', done));
  const address = remote.address(); if (!address || typeof address === 'string') throw new Error('No remote fixture address');
  const origin = `http://127.0.0.1:${address.port}`;
  await writeFile(join(root, `${id}.dc.html`), `<body><p>Passive design</p><img src="${origin}/image"><style>body{background:url('${origin}/css')}</style><script>window.businessScriptRan=true;fetch('${origin}/script')</script></body>`, { mode: 0o600 });
  const server = await startStagingServer({ root, token: randomBytes(32).toString('base64url') });
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
  try {
    browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(`${server.prefix}/${id}.dc.html`, { waitUntil: 'networkidle' }).catch(() => { throw new Error('Synthetic staging navigation failed'); });
    expect(await page.locator('p').textContent()).toBe('Passive design');
    expect(await page.evaluate(() => Reflect.get(window, 'businessScriptRan'))).toBeUndefined();
    expect(hits).toBe(0);
    expect((await page.screenshot()).subarray(0, 8)).toEqual(Buffer.from([137,80,78,71,13,10,26,10]));
  } finally { await browser?.close(); await server.close(); await new Promise<void>(done => remote.close(() => done())); }
}, 30000);

it('streams an authorized staged asset at its exact length without whole-file response chunks', async () => {
  const root = await setup(); const sha = 'b'.repeat(64); const bytes = Buffer.alloc(8 * 1024 * 1024 + 17, 42);
  (await readFile(resolve('packages/cli/test/fixtures/screenshot-400x300.png'))).copy(bytes);
  await writeFile(join(root, sha), bytes, { mode: 0o600 });
  const server = await startStagingServer({ root, token: randomBytes(32).toString('base64url') });
  try {
    const response = await fetch(`${server.prefix}/assets/${sha}`); expect(response.status).toBe(200);
    expect(response.headers.get('content-length')).toBe(String(bytes.length));
    const hash = createHash('sha256'); let received = 0;
    for await (const part of response.body!) { expect(part.byteLength).toBeLessThanOrEqual(1024 * 1024); received += part.byteLength; hash.update(part); }
    expect(received).toBe(bytes.length); expect(hash.digest('hex')).toBe(createHash('sha256').update(bytes).digest('hex'));
  } finally { await server.close(); }
});


it.each(['repeat-x', 'repeat-y', 'missing-corner', 'swapped-corner', 'overflow', 'truncated', 'palette', 'interlaced', 'filter'])('fails closed on valid-dimension calibration PNG with %s before artboard navigation', async fault => {
  const f = await fake(); vi.stubEnv('FAKE_ORCA_MODE', `export-calibration-${fault}`);
  await expect(captureArtboard({ pageId: 'page-1', worktree: f.root, pageUrl: 'http://127.0.0.1:1/e/secret/board.dc.html', width: 80, height: 48, scale: 1 })).rejects.toMatchObject({ code: 'CAPTURE_FIDELITY_UNVERIFIED' });
  const calls = (await readFile(f.log, 'utf8')).trim().split('\n').map(line => JSON.parse(line) as string[]);
  expect(calls.filter(args => args[0] === 'goto')).toHaveLength(1);
  expect(calls.find(args => args[0] === 'goto')!.join(' ')).toContain('/_capture/80/48/1.html');
});
it('serves exact bounded calibration routes under the same authenticated passive CSP', async () => {
  const root = await setup(); const id = randomUUID();
  await writeFile(join(root, `${id}.dc.html`), '<p>Artboard</p>', { mode: 0o600 });
  const server = await startStagingServer({ root, token: 'a'.repeat(43) });
  try {
    const board = await fetch(`${server.prefix}/${id}.dc.html`);
    const response = await fetch(`${server.prefix}/_capture/400/300/2.html`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toBe(board.headers.get('content-security-policy'));
    const html = await response.text(); expect(html).toContain('width:400px;height:300px'); expect(html).not.toMatch(/<script|<iframe|<img|https?:|onload=/i);
    for (const suffix of ['0/300/1', '400/300/4', '400/300/0.5?bad', '4000/4000/3', '1/1/0.5', '400.5/300/1', '9999999999999999999/1/1']) expect((await fetch(`${server.prefix}/_capture/${suffix}.html`)).status).toBe(404);
    expect((await fetch(`${server.prefix.replace('a'.repeat(43), 'wrong')}/_capture/400/300/2.html`)).status).toBe(404);
    expect((await fetch(`${server.prefix}/_capture/400/300/2.html`, { method: 'POST' })).status).toBe(405);
    expect((await fetch(`${server.prefix}/_capture/1/1/1.html`)).status).toBe(200);
    expect((await fetch(`${server.prefix}/_capture/4/4/0.25.html`)).status).toBe(200);
  } finally { await server.close(); }
});


it.each([[1, 1, 1], [4, 4, 0.25], [6, 10, 0.5], [13, 17, 2], [13, 17, 3]] as const)('calibrates tiny or padded %i×%i capture at %sx without a new minimum size', async (width, height, scale) => {
  const f = await fake(); const navigation: string[] = [];
  const bytes = await captureArtboard({ pageId: 'page-1', worktree: f.root, pageUrl: 'http://127.0.0.1:1/e/secret/board.dc.html', width, height, scale, beforeNavigate: async url => { navigation.push(new URL(url).pathname); } });
  expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([width * scale, height * scale]);
  expect(navigation).toEqual([`/e/secret/_capture/${width}/${height}/${scale}.html`, '/e/secret/board.dc.html']);
});

it.each([0, 1, 2, 3, 4])('verifies RGB/RGBA calibration with PNG filter %i', async filter => {
  const f = await fake(); vi.stubEnv('FAKE_ORCA_CALIBRATION_FILTER', String(filter)); vi.stubEnv('FAKE_ORCA_CALIBRATION_RGBA', '1');
  const bytes = await captureArtboard({ pageId: 'page-1', worktree: f.root, pageUrl: 'http://127.0.0.1:1/e/secret/board.dc.html', width: 13, height: 17, scale: 1 });
  expect(bytes.readUInt32BE(16)).toBe(13);
});

it('verifies real Chromium calibration pixels at exact ordinary, tiny and reciprocal-scale geometry', async () => {
  const { chromium } = await import('@playwright/test'); const { verifyCalibration } = await import('../src/export/capture-calibration.js');
  const root = await setup(); const server = await startStagingServer({ root, token: 'b'.repeat(43) });
  const browser = await chromium.launch();
  try {
    for (const [width, height, scale] of [[400, 300, 1], [400, 300, 2], [400, 300, 3], [1, 1, 1], [4, 4, 0.25], [6, 10, 0.5], [13, 17, 3]]) {
      const page = await browser.newPage({ viewport: { width: width!, height: height! }, deviceScaleFactor: scale! });
      expect((await page.goto(`${server.prefix}/_capture/${width}/${height}/${scale}.html`))!.status()).toBe(200);
      const bytes = await page.screenshot();
      expect(() => verifyCalibration(bytes, width! * scale!, height! * scale!, scale!), `${width}x${height}@${scale}, PNG ${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}`).not.toThrow();
      await page.close();
    }
  } finally { await browser.close(); await server.close(); }
}, 30000);


it.each(['png', 'pdf'] as const)('keeps only independently calibrated successes in a partial %s export', async format => {
  const f = await exportFixture();
  vi.stubEnv('DESIGNCANVAS_EXPORT_BACKEND', 'orca'); vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs')); vi.stubEnv('FAKE_ORCA_LOG', join(f.root, 'orca')); vi.stubEnv('FAKE_ORCA_PROJECT', f.project); vi.stubEnv('FAKE_ORCA_MODE', 'export-calibration-first');
  const project = openProject(f.project, { runtimeRoot: f.runtime }); const outputDirectory = join(f.root, 'export');
  const report = await (format === 'png' ? exportPng : exportPdf)(project, { taskId: f.taskId, outputDirectory, scale: 1 });
  expect(report.results).toMatchObject([{ ok: false, error: { code: 'CAPTURE_FIDELITY_UNVERIFIED' } }, { ok: true }]);
  if (format === 'png') { await expect(readFile(join(outputDirectory, `${f.boards[0].id}.png`))).rejects.toMatchObject({ code: 'ENOENT' }); expect((await readFile(join(outputDirectory, `${f.boards[1].id}.png`))).readUInt32BE(16)).toBe(390); }
  else expect((await PDFDocument.load(await readFile(join(outputDirectory, 'export.pdf')))).getPages().map(page => page.getSize())).toEqual([{ width: 390, height: 844 }]);
  expect(JSON.parse(await readFile(report.manifest, 'utf8')).results).toEqual(report.results);
});
it.each(['png', 'pdf'] as const)('publishes no image/PDF when every %s calibration fails', async format => {
  const f = await exportFixture();
  vi.stubEnv('DESIGNCANVAS_EXPORT_BACKEND', 'orca'); vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs')); vi.stubEnv('FAKE_ORCA_LOG', join(f.root, 'orca')); vi.stubEnv('FAKE_ORCA_PROJECT', f.project); vi.stubEnv('FAKE_ORCA_MODE', 'export-calibration-repeat-y');
  const project = openProject(f.project, { runtimeRoot: f.runtime }); const outputDirectory = join(f.root, 'export');
  const report = await (format === 'png' ? exportPng : exportPdf)(project, { taskId: f.taskId, outputDirectory, scale: 1 });
  expect(report.results).toMatchObject([{ ok: false, error: { code: 'CAPTURE_FIDELITY_UNVERIFIED' } }, { ok: false, error: { code: 'CAPTURE_FIDELITY_UNVERIFIED' } }]);
  const { readdir } = await import('node:fs/promises'); expect(await readdir(outputDirectory)).toEqual(['manifest.json']);
});


// Actual Orca 1.4.244 captures of an owned passive same-CSP neutral fixture.
// Chromatic CSS is profile-converted by that host; neutral spatial codes avoid
// cross-channel tolerance that would make distinct marker colors ambiguous.
it.each([1, 2, 3])('verifies actual Orca neutral calibration raster at %sx', async scale => {
  const { verifyCalibration } = await import('../src/export/capture-calibration.js');
  const bytes = await readFile(resolve(`packages/cli/test/fixtures/calibration-orca-400x300-${scale}x.png`));
  expect(() => verifyCalibration(bytes, 400 * scale, 300 * scale, scale)).not.toThrow();
});


it('ingests current Orca local-file screenshots for calibration and artboard without deleting host files', async () => {
  const f = await fake(); vi.stubEnv('FAKE_ORCA_MODE', 'export-file');
  try {
    const bytes = await captureArtboard({ pageId: 'page-1', worktree: f.root, pageUrl: 'http://127.0.0.1:1/e/secret/a', width: 400, height: 300, scale: 1 });
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([400, 300]);
    const paths = (await readFile(f.log + '.files', 'utf8')).trim().split('\n');
    expect(paths).toHaveLength(2); for (const path of paths) expect((await readFile(path)).length).toBeGreaterThan(45);
  } finally {
    for (const path of (await readFile(f.log + '.files', 'utf8')).trim().split('\n')) await rm(path);
  }
});


it.each([['export-file-invalid', 'INVALID_SCREENSHOT'], ['export-file-mismatch', 'CAPTURE_DIMENSIONS_MISMATCH']])('applies PNG validation to local file transport %s', async (mode, code) => {
  const f = await fake(); vi.stubEnv('FAKE_ORCA_MODE', mode!);
  try { await expect(captureArtboard({ pageId: 'page-1', worktree: f.root, pageUrl: 'http://127.0.0.1:1/e/secret/a', width: 400, height: 300, scale: 1 })).rejects.toMatchObject({ code }); }
  finally { for (const path of (await readFile(f.log + '.files', 'utf8')).trim().split('\n')) await rm(path); }
});
