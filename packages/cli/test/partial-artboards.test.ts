import { expect, it } from 'vitest';
import { artboard, fixture } from './cli-fixture.js';
import { importArtboardHtml } from '@designcanvas/core';

it('keeps successful independent artboards and returns ordered per-item errors with nonzero partial exit', async () => {
  const { cli } = await fixture(); await cli(['init']);
  const created = await cli(['task', 'create'], { schemaVersion: 1, name: 'Batch' });
  expect(created.exitCode).toBe(0); const taskId = created.envelope.data.taskId;
  const variant = await cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 0 });
  const variantId = variant.envelope.data.id;
  const result = await cli(['artboard', 'create'], { schemaVersion: 1, taskId, variantId, baseTaskRevision: 1, artboards: [artboard('First'), { ...artboard('Bad'), width: -1 }, artboard('Third')] });
  expect(result.exitCode).not.toBe(0);
  expect(result.envelope).toMatchObject({ schemaVersion: 1, ok: false, error: { code: 'PARTIAL_FAILURE', details: { revision: 3, results: [{ ok: true, data: { name: 'First' } }, { ok: false, error: { code: 'INVALID_INPUT' } }, { ok: true, data: { name: 'Third' } }] } } });
  expect(result.stdout.trim().split('\n')).toHaveLength(1);
  expect((await cli(['artboard', 'list'], { schemaVersion: 1, taskId })).envelope.data.map((item: any) => item.name)).toEqual(['First', 'Third']);
});

it('does not silently adopt a newer revision after a batch conflict', async () => {
  const { cli } = await fixture(); await cli(['init']);
  const created = await cli(['task', 'create'], { schemaVersion: 1, name: 'Batch' });
  expect(created.exitCode).toBe(0); const taskId = created.envelope.data.taskId;
  const variant = await cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 0 });
  const result = await cli(['artboard', 'create'], { schemaVersion: 1, taskId, variantId: variant.envelope.data.id, baseTaskRevision: 0, artboards: [artboard('First'), artboard('Second')] });
  expect(result.exitCode).not.toBe(0);
  expect(result.envelope.error.details.results.map((item: any) => item.error.code)).toEqual(['REVISION_CONFLICT', 'REVISION_CONFLICT']);
  expect((await cli(['artboard', 'list'], { schemaVersion: 1, taskId })).envelope.data).toEqual([]);
});

it('preserves successes across projection failures and the task artboard quota', async () => {
  const { cli } = await fixture(); await cli(['init']);
  const taskId = (await cli(['task', 'create'], { schemaVersion: 1, name: 'Quota' })).envelope.data.taskId;
  const variantId = (await cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 0 })).envelope.data.id;
  const broken = { ...importArtboardHtml(artboard('Broken')), projectData: { pages: [{ component: { tagName: 'h1', components: [] } }] } };
  const result = await cli(['artboard', 'create'], { schemaVersion: 1, taskId, variantId, baseTaskRevision: 1, artboards: [artboard('First'), broken, ...Array.from({ length: 30 }, (_, index) => artboard(`Page ${index}`))] });
  expect(result.envelope.error.details.results[1].error.code).toBe('INVALID_NODE_ID');
  expect(result.envelope.error.details.results.at(-1).error.code).toBe('ARTBOARD_QUOTA_EXCEEDED');
  expect(result.envelope.error.details.results.filter((item: any) => item.ok)).toHaveLength(30);
  const list = await cli(['artboard', 'list'], { schemaVersion: 1, taskId });
  expect(list.envelope.data).toHaveLength(30);
  expect(list.envelope.data.some((item: any) => item.name === 'Broken')).toBe(false);
  expect(result.envelope.error.details.revision).toBe(31);
});
