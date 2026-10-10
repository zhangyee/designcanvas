import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as core from '../src/index.js';
import * as sanitizer from '../src/sanitize.js';
import { fixture } from './storage-fixture.js';
import { document } from './transaction-fixture.js';
import { assetOperation, forgedFont, paddedPng, png, woff2Font } from '../../../test/fixtures/assets.js';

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
