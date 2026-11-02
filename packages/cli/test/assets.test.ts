import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { collectGarbage, getObject, isFsError, openProject, openTask, validProcessIdentity } from '@designcanvas/core';
import { startServer, stopServer } from '../../server/src/index.js';
import { internalRequest } from '../src/server-client.js';
import { fixture } from './cli-fixture.js';
import { assetOperation, paddedPng, png, webpAlphaVp8, webpAlphaVp8l, webpAnimation, webpUnknownTail, webpVp8, webpVp8l, woffFont } from '../../../test/fixtures/assets.js';

afterEach(() => vi.unstubAllEnvs());

it('imports real PNG and font bytes through the offline/online CLI and serves only artboard-referenced assets', async () => {
  const f = await fixture(false, { fakeOrca: true });
  vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs')); vi.stubEnv('FAKE_ORCA_MODE', 'export'); vi.stubEnv('FAKE_ORCA_PROJECT', f.project); vi.stubEnv('FAKE_ORCA_LOG', join(f.root, 'orca.log'));
  await f.cli(['init']);
  const created = await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Assets' });
  const taskId = created.envelope.data.taskId;
  const imported = await f.cli(['transaction', 'apply'], { schemaVersion: 1, taskId, baseTaskRevision: 0, operations: [assetOperation()] });
  const image = createHash('sha256').update(png).digest('hex');
  expect(imported.envelope, imported.stdout).toMatchObject({ ok: true, data: { revision: 1, importedAssets: [{ object: image, mediaType: 'image/png', byteLength: png.length }] } });
  const project = openProject(f.project, { runtimeRoot: f.runtime });
  expect((await collectGarbage(project, taskId)).removedObjects).not.toContain(image);
  expect(await getObject(openTask(project, taskId), image)).toEqual(png);
  await startServer(project);
  try {
    const fontBytes = await woffFont(); const font = createHash('sha256').update(fontBytes).digest('hex');
    const importedFont = await f.cli(['transaction', 'apply'], { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [assetOperation(fontBytes, 'font/woff')] });
    expect(importedFont.envelope, importedFont.stdout).toMatchObject({ ok: true, data: { revision: 2, importedAssets: [{ object: font, mediaType: 'font/woff', byteLength: fontBytes.length }] } });
    const opening = await internalRequest(project, '/internal/open', { taskId }); const url = new URL((await opening.json() as { url: string }).url);
    const response = await fetch(url, { redirect: 'manual' }); const cookie = response.headers.get('set-cookie')!.split(';')[0]!;
    expect((await fetch(url.origin + '/assets/' + image, { headers: { cookie } })).status).toBe(400);
    const variant = await f.cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 2 });
    const board = await f.cli(['artboard', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 3, variantId: variant.envelope.data.id, artboards: [{ name: 'Local', semanticSlot: 'assets', width: 80, height: 60, html: '<style>@font-face{font-family:Local;src:url(/assets/' + font + ')}body{font-family:Local}</style><img width="80" height="60" src="/assets/' + image + '"><p>Local font</p>' }] });
    expect(board.envelope, board.stdout).toMatchObject({ ok: true });
    const asset = await fetch(url.origin + '/assets/' + image, { headers: { cookie } });
    expect(asset.status).toBe(200); expect(asset.headers.get('content-type')).toBe('image/png'); expect(Buffer.from(await asset.arrayBuffer())).toEqual(png);
    const localFont = await fetch(url.origin + '/assets/' + font, { headers: { cookie } }); expect(localFont.status).toBe(200); expect(localFont.headers.get('content-type')).toBe('font/woff');
    const exported = await f.cli(['export', 'png'], { schemaVersion: 1, taskId, outputDirectory: join(f.root, 'exports') });
    expect(exported.envelope, exported.stdout).toMatchObject({ ok: true, data: { results: [{ ok: true, pixelSize: { width: 80, height: 60 } }] } });
    const boardId = board.envelope.data.results[0].data.artboardId;
    const output = await readFile(join(f.root, 'exports', boardId + '.png')); expect(output.readUInt32BE(16)).toBe(80);
    const stale = await f.cli(['transaction', 'apply'], { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [assetOperation()] }); expect(stale.envelope).toMatchObject({ ok: false, error: { code: 'REVISION_CONFLICT' } });
    const dedupe = await f.cli(['transaction', 'apply'], { schemaVersion: 1, taskId, baseTaskRevision: 4, operations: [assetOperation()] });
    expect(dedupe.envelope).toMatchObject({ ok: true, data: { revision: 5, importedAssets: [{ object: image }] } });
    expect((await readdir(join(f.project, '.designcanvas/tasks', taskId, 'objects'))).filter(id => id === image)).toHaveLength(1);
    expect(imported.stdout.trim().split('\n')).toHaveLength(1);
  } finally { await stopServer(project); }
}, 60000);

it('imports genuine WebP variants and unknown tails through the CLI and stages every referenced image for Orca PNG export', async () => {
  const f = await fixture(false, { fakeOrca: true }); await f.cli(['init']); const taskId = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'WebP render regression' })).envelope.data.taskId;
  const images = [webpVp8, webpVp8l, webpAlphaVp8, webpAlphaVp8l, webpAnimation(), webpUnknownTail('extended'), webpUnknownTail('frame')];
  const imported = await f.cli(['transaction', 'apply'], { schemaVersion: 1, taskId, baseTaskRevision: 0, operations: images.map(bytes => assetOperation(bytes, 'image/webp')) });
  expect(imported.envelope, imported.stdout).toMatchObject({ ok: true, data: { revision: 1, importedAssets: images.map(bytes => ({ object: createHash('sha256').update(bytes).digest('hex') })) } });
  const variant = await f.cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 1 });
  const boards = await f.cli(['artboard', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 2, variantId: variant.envelope.data.id, artboards: images.map((bytes, index) => ({ name: 'WebP ' + index, semanticSlot: 'webp-' + index, width: 80, height: 60, html: '<img width="80" height="60" src="/assets/' + createHash('sha256').update(bytes).digest('hex') + '">' })) });
  expect(boards.envelope, boards.stdout).toMatchObject({ ok: true });
  const exported = await f.cli(['export', 'png'], { schemaVersion: 1, taskId, outputDirectory: join(f.root, 'webp-exports') });
  expect(exported.envelope, exported.stdout).toMatchObject({ ok: true, data: { results: images.map(() => ({ ok: true, pixelSize: { width: 80, height: 60 } })) } });
  for (const result of boards.envelope.data.results) { const bytes = await readFile(join(f.root, 'webp-exports', result.data.artboardId + '.png')); expect(bytes.readUInt32BE(16)).toBe(80); expect(bytes.readUInt32BE(20)).toBe(60); }
}, 60000);

it.each([false, true])('atomically rejects the tiny corrupt WebP through the real CLI, online=%s', async online => {
  const f = await fixture(); await f.cli(['init']); const taskId = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Reject WebP' })).envelope.data.taskId;
  const project = openProject(f.project, { runtimeRoot: f.runtime }); const manifest = join(project.root, '.designcanvas/tasks', taskId, 'task.json'); const before = await readFile(manifest);
  const bytes = Buffer.alloc(22); bytes.write('RIFF'); bytes.writeUInt32LE(14, 4); bytes.write('WEBP', 8); bytes.write('VP8L', 12); bytes.writeUInt32LE(1, 16);
  if (online) await startServer(project);
  try {
    const result = await f.cli(['transaction', 'apply'], { schemaVersion: 1, taskId, baseTaskRevision: 0, operations: [assetOperation(bytes, 'image/webp')] });
    expect(result.envelope, result.stdout).toMatchObject({ ok: false, error: { code: 'INVALID_ASSET' } }); expect(await readFile(manifest)).toEqual(before);
    expect(await readdir(join(project.root, '.designcanvas/tasks', taskId, 'objects'))).toEqual([]);
  } finally { if (online) await stopServer(project); }
});

it.each([
  { ...assetOperation(), data: '../private.png', path: '/private.png' },
  { ...assetOperation(), data: 'AA=A' },
  { ...assetOperation(), data: 'a===' },
  { ...assetOperation(), data: 'AB==' },
  { ...assetOperation(), data: png.toString('base64') + '\n' },
  { ...assetOperation(), mediaType: 'image/jpeg' },
  assetOperation(Buffer.from('<svg onload="alert(1)"></svg>'), 'image/svg+xml'),
  assetOperation(Buffer.from('<html><script>alert(1)</script></html>')),
  assetOperation(Buffer.concat([png, Buffer.from('<script>active()</script>')])),
])('rejects unsafe encoded/media input atomically: %j', async operation => {
  const f = await fixture(); await f.cli(['init']); const created = await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Reject' });
  const taskId = created.envelope.data.taskId; const manifest = join(f.project, '.designcanvas/tasks', taskId, 'task.json'); const before = await readFile(manifest);
  const result = await f.cli(['transaction', 'apply'], { schemaVersion: 1, taskId, baseTaskRevision: 0, operations: [operation] });
  expect(result.envelope).toMatchObject({ ok: false }); expect(result.exitCode).toBe(1); expect(await readFile(manifest)).toEqual(before);
});

it('imports a chunked real PNG larger than the previous HTTP cap without a new asset quota', async () => {
  const f = await fixture(); await f.cli(['init']); const created = await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Large chunks' }); const taskId = created.envelope.data.taskId;
  const project = openProject(f.project, { runtimeRoot: f.runtime }); const bytes = paddedPng(26_000_000, 42); const sha = createHash('sha256').update(bytes).digest('hex');
  const data = [bytes.subarray(0, 13_000_000).toString('base64'), bytes.subarray(13_000_000).toString('base64')];
  await startServer(project);
  try { const result = await f.cli(['transaction', 'apply'], { schemaVersion: 1, taskId, baseTaskRevision: 0, operations: [{ ...assetOperation(), data }] }, true);
    expect(result.envelope, result.stdout).toMatchObject({ ok: true, data: { importedAssets: [{ object: sha, byteLength: 26_000_000 }] } }); expect(createHash('sha256').update(await getObject(openTask(project, taskId), sha)).digest('hex')).toBe(sha);
  } finally { await stopServer(project); }
}, 60000);

it.each([
  '{"schemaVersion":1,"taskId":"bad","baseTaskRevision":0,"operations":[{"type":"asset.import","encoding":"base64","mediaType":"image/png","data":{"path":"/private/token"}}]}',
  '{"schemaVersion":1,"__proto__":{"polluted":true}}',
  '{"schemaVersion":1}{"schemaVersion":1}',
  '{"schemaVersion":1,"data":' + '['.repeat(200) + '0' + ']'.repeat(200) + '}',
])('rejects parser structure/path/depth abuse without retaining staged bytes', async contents => {
  const f = await fixture(); await f.cli(['init']); const input = join(f.root, 'invalid.json'); const { writeFile } = await import('node:fs/promises'); await writeFile(input, contents);
  // Pass a raw file to the real bin, rather than JSON.stringifying away the malformed input.
  const result = await f.cli(['transaction', 'apply', '--input', input]);
  expect(result.exitCode).toBe(1); expect(result.envelope.ok).toBe(false);
  expect((await readdir(join(f.project, '.designcanvas'))).filter(name => name.startsWith('.asset-import-'))).toEqual([]);
});
it('recovers a real killed CLI import process without exposing or committing partial staging', async () => {
  const f = await fixture(); await f.cli(['init']); const taskId = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Interrupted' })).envelope.data.taskId;
  const project = openProject(f.project, { runtimeRoot: f.runtime });
  const child = spawn(process.execPath, [resolve('packages/cli/dist/bin.js'), 'transaction', 'apply', '--json', '--input', '-'], { cwd: f.project, env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: f.runtime }, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.write('{"schemaVersion":1,"taskId":' + JSON.stringify(taskId) + ',"baseTaskRevision":0,"operations":[{"type":"asset.import","encoding":"base64","mediaType":"image/png","data":[' + JSON.stringify(png.toString('base64')) + ',');
  try {
    // Cleanup may remove staging only after the importer publishes its lease.
    // Directory existence alone races the owner.json write/fsync boundary.
    let ownedStaging = false;
    for (let n = 0; n < 200; n++) {
      for (const name of (await readdir(project.dataRoot)).filter(name => name.startsWith('.asset-import-'))) {
        try {
          const owner: unknown = JSON.parse(await readFile(join(project.dataRoot, name, 'owner.json'), 'utf8'));
          ownedStaging = !!owner && typeof owner === 'object' && 'pid' in owner && owner.pid === child.pid && child.pid !== undefined && 'identity' in owner && validProcessIdentity(owner.identity);
        } catch (error) { if (!isFsError(error, 'ENOENT') && !(error instanceof SyntaxError)) throw error; }
        if (ownedStaging) break;
      }
      if (ownedStaging) break;
      await new Promise(done => setTimeout(done, 10));
    }
    expect(ownedStaging).toBe(true); const closed = once(child, 'close'); child.kill('SIGKILL'); await closed;
    expect((await f.cli(['task', 'show'], { schemaVersion: 1, taskId })).envelope.data.taskRevision).toBe(0);
    await collectGarbage(project, taskId); expect((await readdir(project.dataRoot)).filter(name => name.startsWith('.asset-import-'))).toEqual([]);
    expect(await readdir(join(openTask(project, taskId).root, 'objects'))).toEqual([]);
  } finally { if (child.exitCode === null && child.signalCode === null) { const closed = once(child, 'close'); child.kill('SIGKILL'); await closed; } }
});
