import { readFile, writeFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { setup } from './transaction-fixture.js';
import { futureAssetTask } from '../../../test/fixtures/future-task.js';
import { png } from '../../../test/fixtures/assets.js';

for (const nested of [false, true]) it(`reads a real future asset task with ${nested ? 'all common nested' : 'asset-only'} metadata without changing stored bytes`, async () => {
  const f = await setup(); const future = await futureAssetTask(f.project, f.taskId, f.artboard, nested);
  const view = (await core.listTasks(f.project))[0]!;
  expect(view).toMatchObject({ schemaVersion: 2, readOnly: true, upgradeNotice: expect.stringMatching(/upgrade.*read-only/i), assets: [{ object: future.hash, mediaType: 'image/png', byteLength: png.length }] });
  expect(view.assets![0]).not.toHaveProperty('futureMetadata'); expect(view.variants[0]).not.toHaveProperty('futureMetadata');
  expect(view.snapshots).toHaveLength(future.manifest.snapshots.length);
  expect(await core.ensureArtboardProjection(f.project, f.taskId, f.artboard.id)).toContain(`/assets/${future.hash}`);
  await expect(core.readTask(f.project, f.taskId)).rejects.toMatchObject({ code: 'SCHEMA_TOO_NEW' });
  await expect(core.applyTransaction(f.project, f.patch(2, 'color', 'red'))).rejects.toMatchObject({ code: 'SCHEMA_TOO_NEW' });
  await expect(core.collectGarbage(f.project, f.taskId)).rejects.toMatchObject({ code: 'SCHEMA_TOO_NEW' });
  expect(await readFile(future.path, 'utf8')).toBe(future.bytes);
  for (const projection of future.projections) expect(await readFile(projection.path)).toEqual(projection.bytes);
  for (const object of future.objects) expect(await core.getObject(future.task, object.object)).toEqual(object.bytes);
});

it('reports an upgrade error, not an internal parser error, when a future common asset field is unsupported', async () => {
  const f = await setup(); const future = await futureAssetTask(f.project, f.taskId, f.artboard);
  const bytes = JSON.stringify({ ...future.future, assets: [{ ...future.future.assets[0], object: '/arbitrary/project/path' }] }); await writeFile(future.path, bytes);
  await expect(core.readTaskView(f.project, f.taskId)).rejects.toMatchObject({ code: 'SCHEMA_TOO_NEW', message: expect.stringMatching(/upgrade/i) });
  expect(await readFile(future.path, 'utf8')).toBe(bytes);
});

it('keeps supported snapshot common fields when only unknown nested snapshot metadata is added', async () => {
  const f = await setup(); const future = await futureAssetTask(f.project, f.taskId, f.artboard, true);
  const bytes = JSON.stringify({ ...future.future, assets: future.manifest.assets }); await writeFile(future.path, bytes);
  const view = await core.readTaskView(f.project, f.taskId);
  expect(view.snapshots).toEqual(future.manifest.snapshots); expect(view.variants).toEqual(future.manifest.variants);
  expect(await readFile(future.path, 'utf8')).toBe(bytes);
});
