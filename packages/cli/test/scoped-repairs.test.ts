import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { getObject } from '@designcanvas/core';
import { executeOffline } from '../src/offline-client.js';
import { executeOnline } from '../src/server-client.js';
import { service } from '../../server/test/fixture.js';
import { futureAssetTask } from '../../../test/fixtures/future-task.js';
import { png } from '../../../test/fixtures/assets.js';

for (const nested of [false, true]) it(`serves future ${nested ? 'nested common' : 'asset-only'} fields read-only across list/show/open/manifest/projection/assets`, async () => {
  const s = await service(); const future = await futureAssetTask(s.project, s.taskId, s.artboard, nested); const input = { schemaVersion: 1, taskId: s.taskId };
  for (const show of [() => executeOnline(s.project, 'task show', input), () => executeOffline('task show', input, s.project.root)]) expect(await show()).toMatchObject({ readOnly: true, upgradeNotice: expect.stringMatching(/upgrade/i) });
  for (const list of [() => executeOffline('task list', { schemaVersion: 1 }, s.project.root), () => executeOnline(s.project, 'task list', { schemaVersion: 1 })]) expect(await list()).toMatchObject([{ taskId: s.taskId, readOnly: true }]);
  const opening = await s.cli('/internal/open', { taskId: s.taskId }); expect(opening.status).toBe(200);
  const url = (await opening.json() as { url: string }).url; const redeemed = await fetch(url, { redirect: 'manual' }); expect(redeemed.status).toBe(303);
  const cookie = redeemed.headers.get('set-cookie')!.split(';')[0]!;
  const manifest = await fetch(`${s.origin}/tasks/${s.taskId}/manifest`, { headers: { cookie } }); expect(manifest.status).toBe(200); expect(await manifest.json()).toMatchObject({ readOnly: true, assets: [{ object: future.hash, mediaType: 'image/png', byteLength: png.length }] });
  const projection = await fetch(`${s.origin}/tasks/${s.taskId}/artboards/${s.artboard.id}/projection`, { headers: { cookie } }); expect(projection.status).toBe(200); expect(await projection.text()).toContain(`/assets/${future.hash}`);
  const asset = await fetch(`${s.origin}/assets/${future.hash}`, { headers: { cookie } }); expect(asset.status).toBe(200); expect(Buffer.from(await asset.arrayBuffer())).toEqual(png);
  const outputDirectory = join(s.project.root, 'must-not-export');
  for (const command of ['task rename', 'snapshot create', 'transaction apply', 'task delete', 'variant create', 'artboard create', 'export png', 'export pdf'] as const) {
    const request = command === 'task rename' || command === 'snapshot create' ? { ...input, baseTaskRevision: 2, name: 'Do not write' } : command === 'transaction apply' ? s.patch(2, 'color', 'red') : command === 'variant create' ? { ...input, baseTaskRevision: 2 } : command === 'artboard create' ? { ...input, baseTaskRevision: 2, variantId: s.variantId, artboards: [s.artboard] } : command.startsWith('export ') ? { ...input, outputDirectory } : input;
    for (const execute of [() => executeOffline(command, request, s.project.root), () => executeOnline(s.project, command, request)]) await expect(execute()).rejects.toMatchObject({ code: 'SCHEMA_TOO_NEW' });
  }
  await expect(stat(outputDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(future.path, 'utf8')).toBe(future.bytes);
  for (const cache of future.projections) expect(await readFile(cache.path)).toEqual(cache.bytes);
  for (const object of future.objects) expect(await getObject(future.task, object.object)).toEqual(object.bytes);
});

it('returns stable upgrade errors on both transports for unsupported future common asset fields', async () => {
  const s = await service(); const future = await futureAssetTask(s.project, s.taskId, s.artboard); const input = { schemaVersion: 1, taskId: s.taskId };
  const bytes = JSON.stringify({ ...future.future, assets: [{ ...future.future.assets[0], object: '/arbitrary/project/path' }] }); await writeFile(future.path, bytes);
  for (const show of [() => executeOffline('task show', input, s.project.root), () => executeOnline(s.project, 'task show', input)]) await expect(show()).rejects.toMatchObject({ code: 'SCHEMA_TOO_NEW', message: expect.stringMatching(/upgrade/i) });
  const opening = await s.cli('/internal/open', { taskId: s.taskId }); expect(opening.status).toBe(400); expect(await opening.json()).toMatchObject({ error: { code: 'SCHEMA_TOO_NEW' } });
  expect(await readFile(future.path, 'utf8')).toBe(bytes);
});
