import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as core from '../src/index.js';
import * as sanitizer from '../src/sanitize.js';
import { fixture } from './storage-fixture.js';
import { document } from './transaction-fixture.js';
import { assetOperation, forgedFont, paddedPng, png, webpAlphaVp8, webpAlphaVp8l, webpAnimation, webpChunk, webpContainer, webpUnknownTail, webpVp8, webpVp8l, woff2Font } from '../../../test/fixtures/assets.js';

async function state() { const root = await fixture(); const project = await core.initializeProject(root); const manifest = await core.createTask(project, { name: 'Binary' }); return { root, project, taskId: manifest.taskId }; }
function transaction(taskId: string, baseTaskRevision: number, operations: unknown[]) { return { schemaVersion: 1, taskId, baseTaskRevision, operations } as core.TransactionV1; }

it('retains imported ownership and snapshot assets, then collects assets after every canonical reference expires', async () => {
  const f = await state(); const task = core.openTask(f.project, f.taskId); const sha = createHash('sha256').update(png).digest('hex');
  await core.applyTransaction(f.project, transaction(f.taskId, 0, [assetOperation()]));
  const saved = await core.createSnapshot(f.project, f.taskId, 'With image', 1);
  await core.applyTransaction(f.project, transaction(f.taskId, 2, [{ type: 'asset.release', object: sha }]));
  expect((await collect()).removedObjects).not.toContain(sha);
  await core.restoreSnapshot(f.project, f.taskId, saved.id, 3);
  expect(await core.readTask(f.project, f.taskId)).toMatchObject({ taskRevision: 4, assets: [{ object: sha }] });
  expect(await core.getObject(task, sha)).toEqual(png);
  const noImage = (await core.readTask(f.project, f.taskId)).snapshots.find(snapshot => snapshot.kind === 'automatic' && snapshot.taskRevision === 3)!;
  await core.restoreSnapshot(f.project, f.taskId, noImage.id, 4);
  expect((await core.readTask(f.project, f.taskId)).assets).toEqual([]);
  // Manual snapshots retain their imported bytes even if current ownership is released.
  expect((await collect()).removedObjects).not.toContain(sha);
  // Fixture-only removal of the explicitly named snapshot roots emulates retained-root expiry.
  const manifest = await core.readTask(f.project, f.taskId); manifest.snapshots = [];
  await writeFile(join(task.root, 'task.json'), JSON.stringify(manifest));
  expect((await collect()).removedObjects).toContain(sha);
  async function collect() { return core.collectGarbage(f.project, f.taskId); }
});

it.each(['after-object-write', 'before-manifest-rename'] as const)('leaves the old manifest intact after asset import crash at %s', async failAt => {
  const f = await state(); const task = core.openTask(f.project, f.taskId); const path = join(task.root, 'task.json'); const before = await readFile(path);
  await expect(core.applyTransaction(f.project, transaction(f.taskId, 0, [assetOperation()]), { failAt })).rejects.toMatchObject({ code: 'INJECTED_FAILURE' });
  expect(await readFile(path)).toEqual(before); expect((await core.readTask(f.project, f.taskId)).taskRevision).toBe(0);
  expect((await core.collectGarbage(f.project, f.taskId)).removedObjects).toContain(createHash('sha256').update(png).digest('hex'));
  expect(await readdir(join(task.root, 'objects'))).toEqual([]);
});

it('keeps a committed asset reachable after a post-rename crash and rejects stale structural retry', async () => {
  const f = await state();
  await expect(core.applyTransaction(f.project, transaction(f.taskId, 0, [assetOperation()]), { failAt: 'after-manifest-rename' })).rejects.toMatchObject({ code: 'INJECTED_FAILURE' });
  expect(await core.readTask(f.project, f.taskId)).toMatchObject({ taskRevision: 1, assets: [{ byteLength: png.length }] });
  expect((await core.collectGarbage(f.project, f.taskId)).removedObjects).toEqual([]);
  await expect(core.applyTransaction(f.project, transaction(f.taskId, 0, [assetOperation()]))).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
});

it('counts exactly 500,000,000 unique reachable binary bytes, including retained snapshot ownership', async () => {
  const f = await state(); const task = core.openTask(f.project, f.taskId); const assets: { object: string; mediaType: string; byteLength: number }[] = [];
  // Actual bytes, no quota mocks or sparse fake lengths. Seed canonical fixture roots once.
  for (let index = 0; index < 31; index++) { const bytes = paddedPng(16_000_000, index); assets.push({ object: await core.putObject(task, bytes), mediaType: 'image/png', byteLength: bytes.length }); }
  const tail = paddedPng(4_000_000, 31); assets.push({ object: await core.putObject(task, tail), mediaType: 'image/png', byteLength: tail.length });
  const manifest = await core.readTask(f.project, f.taskId); const snapshotId = randomUUID();
  const saved = await core.putObject(task, Buffer.from(JSON.stringify({ ...manifest, assets, snapshots: [] })));
  await writeFile(join(task.root, 'task.json'), JSON.stringify({ ...manifest, assets: [], snapshots: [{ schemaVersion: 1, id: snapshotId, taskRevision: 0, manifestObject: saved, kind: 'manual', name: 'Full assets', pinned: false, createdAt: new Date().toISOString() }] }));
  const imported = await core.applyTransaction(f.project, transaction(f.taskId, 0, [assetOperation(tail)])); expect(imported).toMatchObject({ revision: 1, importedAssets: [{ object: assets.at(-1)!.object }] });
  const before = await readFile(join(task.root, 'task.json'));
  await expect(core.applyTransaction(f.project, transaction(f.taskId, 1, [assetOperation()]))).rejects.toMatchObject({ code: 'ASSET_QUOTA_EXCEEDED' });
  expect(await readFile(join(task.root, 'task.json'))).toEqual(before);
  expect((await core.collectGarbage(f.project, f.taskId)).removedObjects).not.toContain(assets[0]!.object);
}, 120000);

it('rejects over-quota encoded length before decoding or writing objects', async () => {
  const f = await state();
  const chunk = 'A'.repeat(32 * 1024 * 1024);
  await expect(core.applyTransaction(f.project, transaction(f.taskId, 0, [{ ...assetOperation(), data: Array(21).fill(chunk) }]))).rejects.toBeDefined();
  expect(await readdir(join(core.openTask(f.project, f.taskId).root, 'objects'))).toEqual([]);
});
it('traces large canonical JSON roots instead of treating every object over 32MiB as a binary leaf', async () => {
  const f = await state(); const task = core.openTask(f.project, f.taskId); const sha = await core.putObject(task, png);
  const manifest = await core.readTask(f.project, f.taskId);
  manifest.briefObject = await core.putObject(task, Buffer.from(JSON.stringify({ schemaVersion: 1, text: 'x'.repeat(33 * 1024 * 1024), assets: ['/assets/' + sha] })));
  await writeFile(join(task.root, 'task.json'), JSON.stringify(manifest));
  expect((await core.collectGarbage(f.project, f.taskId)).removedObjects).not.toContain(sha);
});
it.each(['woff', 'woff2'] as const)('rejects active garbage behind a forged %s magic/header, atomically', async type => {
  const f = await state(); const before = await readFile(join(core.openTask(f.project, f.taskId).root, 'task.json'));
  await expect(core.applyTransaction(f.project, transaction(f.taskId, 0, [assetOperation(forgedFont(type), 'font/' + type)]))).rejects.toMatchObject({ code: 'INVALID_ASSET' });
  expect(await readFile(join(core.openTask(f.project, f.taskId).root, 'task.json'))).toEqual(before);
});
it('imports a real Brotli-compressed WOFF2 font with null-transform glyph tables', async () => {
  const f = await state(); const bytes = await woff2Font();
  expect(await core.applyTransaction(f.project, transaction(f.taskId, 0, [assetOperation(bytes, 'font/woff2')]))).toMatchObject({ importedAssets: [{ mediaType: 'font/woff2', byteLength: bytes.length }] });
});
it('does not reproject canonical artboards proven to contain no resource URLs during asset accounting', async () => {
  const f = await state(); const artboard = document(); const task = core.openTask(f.project, f.taskId);
  await core.applyTransaction(f.project, transaction(f.taskId, 0, [{ type: 'variant.create', variantId: randomUUID(), artboards: [artboard] }]));
  const spy = vi.spyOn(sanitizer, 'sanitizeDesignHtml');
  try { expect(await core.reachableAssetBytes(task, await core.readTask(f.project, f.taskId))).toBe(0); expect(spy).not.toHaveBeenCalled(); }
  finally { spy.mockRestore(); }
});
it('keeps HTML-entity-encoded image references reachable after ownership is released', async () => {
  const f = await state(); const artboard = document(); const imageId = randomUUID(); const sha = createHash('sha256').update(png).digest('hex'); const task = core.openTask(f.project, f.taskId);
  artboard.projectData = { pages: [{ component: { type: 'wrapper', components: [{ tagName: 'main', attributes: { 'data-dc-id': artboard.nodes[0]!.id }, content: `<img data-dc-id="${imageId}" src="&#47;assets&#47;${sha}">` }] } }] };
  artboard.nodes.push({ id: imageId, locked: false, hidden: false });
  await core.applyTransaction(f.project, transaction(f.taskId, 0, [assetOperation(), { type: 'variant.create', variantId: randomUUID(), artboards: [artboard] }, { type: 'asset.release', object: sha }]));
  expect(await core.reachableAssetBytes(task, await core.readTask(f.project, f.taskId))).toBe(png.length);
  expect((await core.collectGarbage(f.project, f.taskId)).removedObjects).not.toContain(sha);
});

it('atomically rejects a 22-byte RIFF WebP containing only a zero VP8L byte', async () => {
  const f = await state(); const task = core.openTask(f.project, f.taskId); const manifestPath = join(task.root, 'task.json'); const before = await readFile(manifestPath);
  const bytes = Buffer.alloc(22); bytes.write('RIFF'); bytes.writeUInt32LE(14, 4); bytes.write('WEBP', 8); bytes.write('VP8L', 12); bytes.writeUInt32LE(1, 16);
  await expect(core.applyTransaction(f.project, transaction(f.taskId, 0, [assetOperation(bytes, 'image/webp')]))).rejects.toMatchObject({ code: 'INVALID_ASSET' });
  expect(await readFile(manifestPath)).toEqual(before); expect((await core.readTask(f.project, f.taskId)).taskRevision).toBe(0);
  expect(await readdir(join(task.root, 'objects'))).toEqual([]);
});

function malformedWebp(kind: string): Buffer {
  const lossy = Buffer.from(webpVp8.subarray(20)); const lossless = Buffer.from(webpVp8l.subarray(20, 37));
  const canvas = Buffer.from(webpAlphaVp8l.subarray(20, 30)); const alpha = Buffer.from(webpAlphaVp8.subarray(38, 45));
  if (kind === 'vp8-header') return webpContainer(webpChunk('VP8 ', lossy.subarray(0, 9)));
  if (kind === 'vp8-no-body') return webpContainer(webpChunk('VP8 ', lossy.subarray(0, 10)));
  if (kind === 'vp8-signature') lossy[3] = 0;
  if (kind === 'vp8-interframe') lossy[0]! |= 1;
  if (kind === 'vp8-version') lossy[0]! |= 8;
  if (kind === 'vp8-zero-width') lossy.writeUInt16LE(0, 6);
  if (kind === 'vp8-zero-height') lossy.writeUInt16LE(0, 8);
  if (kind === 'vp8-partition') lossy.writeUIntLE(0xfffff0, 0, 3);
  if (kind.startsWith('vp8-')) return webpContainer(webpChunk('VP8 ', lossy));
  if (kind === 'vp8l-header') return webpContainer(webpChunk('VP8L', lossless.subarray(0, 4)));
  if (kind === 'vp8l-no-body') return webpContainer(webpChunk('VP8L', lossless.subarray(0, 5)));
  if (kind === 'vp8l-signature') lossless[0] = 0;
  if (kind === 'vp8l-version') lossless[4]! |= 32;
  if (kind.startsWith('vp8l-')) return webpContainer(webpChunk('VP8L', lossless));
  if (kind === 'vp8x-length') return webpContainer(webpChunk('VP8X', canvas.subarray(0, 9)), webpVp8l.subarray(12));
  if (kind === 'vp8x-reserved') canvas[1] = 1;
  if (kind === 'vp8x-reserved-flag') canvas[0]! |= 1;
  if (kind === 'vp8x-canvas-overflow') canvas.fill(255, 4, 10);
  if (kind === 'vp8x-canvas-mismatch') canvas[4] = 4;
  if (kind === 'vp8x-missing-iccp') canvas[0]! |= 32;
  if (kind.startsWith('vp8x-')) return webpContainer(webpChunk('VP8X', canvas), webpAlphaVp8l.subarray(30));
  if (kind === 'alpha-missing-flag') canvas[0] = 0;
  if (kind === 'alpha-reserved') alpha[0] = 64;
  if (kind === 'alpha-compression') alpha[0] = 2;
  if (kind === 'alpha-preprocess') alpha[0] = 32;
  if (kind === 'alpha-length') return webpContainer(webpChunk('VP8X', canvas), webpChunk('ALPH', alpha.subarray(0, 6)), webpVp8.subarray(12));
  if (kind === 'alpha-lossless-conflict') return webpContainer(webpChunk('VP8X', canvas), webpChunk('ALPH', alpha), webpAlphaVp8l.subarray(30));
  if (kind.startsWith('alpha-')) return webpContainer(webpChunk('VP8X', canvas), webpChunk('ALPH', alpha), webpVp8.subarray(12));
  if (kind === 'duplicate-image') return webpContainer(webpVp8l.subarray(12), webpVp8l.subarray(12));
  if (kind === 'late-vp8x') return webpContainer(webpVp8l.subarray(12), webpChunk('VP8X', canvas));
  if (kind === 'late-iccp') { canvas[0] = 32; return webpContainer(webpChunk('VP8X', canvas), webpVp8l.subarray(12), webpChunk('ICCP', Buffer.from([1]))); }
  if (kind === 'nonzero-padding') { const bytes = Buffer.from(webpVp8l); bytes[bytes.length - 1] = 1; return bytes; }
  const animation = webpAnimation();
  if (kind === 'animation-no-frame') return webpContainer(animation.subarray(12, 30), animation.subarray(30, 44));
  if (kind === 'animation-no-control') return webpContainer(animation.subarray(12, 30), animation.subarray(44));
  if (kind === 'animation-frame-header') return webpContainer(animation.subarray(12, 30), animation.subarray(30, 44), webpChunk('ANMF', Buffer.alloc(15)));
  if (kind === 'animation-frame-bounds') animation[52] = 1;
  if (kind === 'animation-frame-dimensions') animation[58] = 0;
  return animation;
}
it.each(['vp8-header', 'vp8-no-body', 'vp8-signature', 'vp8-interframe', 'vp8-version', 'vp8-zero-width', 'vp8-zero-height', 'vp8-partition', 'vp8l-header', 'vp8l-no-body', 'vp8l-signature', 'vp8l-version', 'vp8x-length', 'vp8x-reserved', 'vp8x-reserved-flag', 'vp8x-canvas-overflow', 'vp8x-canvas-mismatch', 'vp8x-missing-iccp', 'alpha-missing-flag', 'alpha-reserved', 'alpha-compression', 'alpha-preprocess', 'alpha-length', 'alpha-lossless-conflict', 'duplicate-image', 'late-vp8x', 'late-iccp', 'nonzero-padding', 'animation-no-frame', 'animation-no-control', 'animation-frame-header', 'animation-frame-bounds', 'animation-frame-dimensions'])('atomically rejects invalid WebP structure: %s', async kind => {
  const f = await state(); const task = core.openTask(f.project, f.taskId); const before = await readFile(join(task.root, 'task.json'));
  await expect(core.applyTransaction(f.project, transaction(f.taskId, 0, [assetOperation(malformedWebp(kind), 'image/webp')]))).rejects.toMatchObject({ code: 'INVALID_ASSET' });
  expect(await readFile(join(task.root, 'task.json'))).toEqual(before); expect(await readdir(join(task.root, 'objects'))).toEqual([]);
});
it.each([['VP8', webpVp8], ['VP8L', webpVp8l], ['VP8X/ALPH/VP8', webpAlphaVp8], ['VP8X/VP8L', webpAlphaVp8l], ['ANIM/ANMF', webpAnimation()]] as const)('imports genuine WebP encoded image data: %s', async (_kind, bytes) => {
  const f = await state(); const result = await core.applyTransaction(f.project, transaction(f.taskId, 0, [assetOperation(bytes, 'image/webp')]));
  expect(result.importedAssets).toEqual([{ object: createHash('sha256').update(bytes).digest('hex'), mediaType: 'image/webp', byteLength: bytes.length }]);
});
it.each([['extended', 0], ['extended', 2], ['extended', 3], ['frame', 0], ['frame', 2], ['frame', 3]] as const)('commits a valid WebP with an unknown chunk at the %s tail, payload bytes=%s', async (position, length) => {
  const f = await state(); const bytes = webpUnknownTail(position, Buffer.alloc(length, 1));
  const result = await core.applyTransaction(f.project, transaction(f.taskId, 0, [assetOperation(bytes, 'image/webp')]));
  const object = createHash('sha256').update(bytes).digest('hex');
  expect(result).toMatchObject({ revision: 1, importedAssets: [{ object, mediaType: 'image/webp', byteLength: bytes.length }] });
  expect(Buffer.from(await core.getObject(core.openTask(f.project, f.taskId), object)).equals(bytes)).toBe(true);
  expect((await core.readTask(f.project, f.taskId)).assets).toEqual([{ object, mediaType: 'image/webp', byteLength: bytes.length }]);
});

function malformedUnknownWebp(position: 'extended' | 'frame', kind: string): Buffer {
  const bytes = webpUnknownTail(position); const tail = Buffer.from(bytes.subarray(-12));
  if (kind === 'nonzero-padding') tail[11] = 1;
  if (kind === 'excessive-length') tail.writeUInt32LE(0xfffffff0, 4);
  const unknown = kind === 'truncated-payload' ? tail.subarray(0, 10) : kind === 'truncated-header' ? tail.subarray(0, 6) : tail;
  if (position === 'frame') {
    const frameHeader = bytes.subarray(52, 68); const image = bytes.subarray(68, 94);
    const parts = kind === 'before-image' ? [unknown, image] : kind === 'known-after-tail' ? [image, unknown, webpChunk('EXIF', Buffer.from([1]))] : [image, unknown];
    return webpContainer(bytes.subarray(12, 30), bytes.subarray(30, 44), webpChunk('ANMF', Buffer.concat([frameHeader, ...parts])));
  }
  const extended = Buffer.from(bytes.subarray(12, 30)); const image = bytes.subarray(30, 56);
  if (kind === 'known-after-tail') { extended[8]! |= 8; return webpContainer(extended, image, unknown, webpChunk('EXIF', Buffer.from([1]))); }
  return kind === 'before-image' ? webpContainer(extended, unknown, image) : webpContainer(extended, image, unknown);
}
it.each(['extended', 'frame'] as const)('atomically rejects unknown WebP chunks before reconstruction or outside a well-formed %s tail', async position => {
  for (const kind of ['before-image', 'known-after-tail', 'nonzero-padding', 'excessive-length', 'truncated-payload', 'truncated-header']) {
    const f = await state(); const task = core.openTask(f.project, f.taskId); const before = await readFile(join(task.root, 'task.json'));
    await expect(core.applyTransaction(f.project, transaction(f.taskId, 0, [assetOperation(malformedUnknownWebp(position, kind), 'image/webp')])), kind).rejects.toMatchObject({ code: 'INVALID_ASSET' });
    expect(await readFile(join(task.root, 'task.json')), kind).toEqual(before); expect(await readdir(join(task.root, 'objects')), kind).toEqual([]);
  }
});
it('atomically rejects unknown WebP chunks in a simple file or before/between animation frames', async () => {
  const animation = webpAnimation(); const tail = webpChunk('dcZZ', Buffer.from([1, 2, 3]));
  for (const bytes of [webpContainer(webpVp8l.subarray(12), tail), webpContainer(animation.subarray(12, 30), animation.subarray(30, 44), tail, animation.subarray(44)), webpContainer(animation.subarray(12, 30), animation.subarray(30, 44), animation.subarray(44), tail, animation.subarray(44))]) {
    const f = await state(); const task = core.openTask(f.project, f.taskId); const before = await readFile(join(task.root, 'task.json'));
    await expect(core.applyTransaction(f.project, transaction(f.taskId, 0, [assetOperation(bytes, 'image/webp')]))).rejects.toMatchObject({ code: 'INVALID_ASSET' });
    expect(await readFile(join(task.root, 'task.json'))).toEqual(before); expect(await readdir(join(task.root, 'objects'))).toEqual([]);
  }
});
it('commits multiple padded unknown chunks after the last animation frame', async () => {
  const f = await state(); const animation = webpAnimation();
  const bytes = webpContainer(animation.subarray(12), webpChunk('dcZZ', Buffer.alloc(0)), webpChunk('dcYY', Buffer.from([1, 2, 3])));
  expect(await core.applyTransaction(f.project, transaction(f.taskId, 0, [assetOperation(bytes, 'image/webp')]))).toMatchObject({ revision: 1, importedAssets: [{ mediaType: 'image/webp', byteLength: bytes.length }] });
});
