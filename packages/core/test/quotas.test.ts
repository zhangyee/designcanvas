import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { fixture } from './storage-fixture.js';

it('allows exactly 30 artboards across variants and rejects the next one', async () => {
  const project = await core.initializeProject(await fixture());
  const task = await core.createTask(project, { name: 'Checkout' });
  const variants = [1, 2].map(number => ({ id: randomUUID(), number, name: 'Direction', artboards: Array.from({ length: 15 }, () => ({ id: randomUUID(), name: 'Page', semanticSlot: 'page', object: 'a'.repeat(64) })) }));
  expect(() => core.checkArtboardQuota({ ...task, variants }, 0)).not.toThrow();
  expect(() => core.checkArtboardQuota({ ...task, variants }, 1)).toThrowError(expect.objectContaining({ code: 'ARTBOARD_QUOTA_EXCEEDED' }));
});
it('allows exactly 500 MB of local assets and rejects one extra byte', () => {
  expect(() => core.checkAssetQuota(499_999_999, 1)).not.toThrow();
  expect(() => core.checkAssetQuota(500_000_000, 1)).toThrowError(expect.objectContaining({ code: 'ASSET_QUOTA_EXCEEDED' }));
  for (const size of [-1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) expect(() => core.checkAssetQuota(size, 0)).toThrow();
});
it('counts unique referenced asset bytes per task rather than JSON or unreferenced objects', async () => {
  const project = await core.initializeProject(await fixture());
  const manifest = await core.createTask(project, { name: 'Assets' });
  const task = core.openTask(project, manifest.taskId);
  const asset = await core.putObject(task, Buffer.from('hello'));
  await core.putObject(task, Buffer.from('{"json":"not an asset"}'));
  expect(await core.countAssetBytes(task, [asset, asset])).toBe(5);
});
