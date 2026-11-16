import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { document, setup } from './transaction-fixture.js';
import { png } from '../../../test/fixtures/assets.js';

const rename = (taskId: string, variantId: string, baseTaskRevision: number, name: string): core.TransactionV1 => ({ schemaVersion: 1, taskId, baseTaskRevision, operations: [{ type: 'variant.rename', variantId, name }] });
async function bytes(root: string): Promise<Record<string, Buffer>> {
  const result: Record<string, Buffer> = {};
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isDirectory()) for (const [path, value] of Object.entries(await bytes(join(root, entry.name)))) result[`${entry.name}/${path}`] = value;
    else result[entry.name] = await readFile(join(root, entry.name));
  }
  return result;
}

it('commits Unicode variant metadata with history and notification while preserving every design reference and private comment', async () => {
  const { project, taskId, variantId, artboard } = await setup();
  const second = document();
  const first = { ...artboard, interactions: [{ triggerNodeId: artboard.nodes[0]!.id, event: 'click' as const, action: { type: 'navigate' as const, targetArtboardId: second.id } }] };
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.create', variantId, artboard: second }, { type: 'artboard.replace', artboard: first }, { type: 'asset.import', encoding: 'base64', mediaType: 'image/png', data: png.toString('base64') }] });
  await core.createSnapshot(project, taskId, 'Keep this snapshot', 2);
  await core.createComment(project, taskId, { baseRevision: 0, anchor: { artboardId: artboard.id, baseTaskRevision: 3, baseArtboardRevision: 2 }, body: 'Private feedback' });
  const task = core.openTask(project, taskId); const before = await core.readTask(project, taskId); const beforeBytes = await bytes(task.root);
  const events: core.CommittedRevision[] = []; const unsubscribe = core.subscribeCommits(project, event => events.push(event));
  try {
    expect(await core.applyTransaction(project, rename(taskId, variantId, 3, '极简 · Minimal'))).toEqual({ taskId, revision: 4, changedArtboards: [] });
  } finally { unsubscribe(); }
  const after = await core.readTask(core.openProject(project.root), taskId);
  expect(after).toEqual({ ...before, taskRevision: 4, updatedAt: after.updatedAt, historyObject: after.historyObject, variants: [{ ...before.variants[0]!, name: '极简 · Minimal' }] });
  expect(events).toEqual([{ taskId, revision: 4, changedArtboards: [] }]);
  expect(JSON.parse(Buffer.from(await core.getObject(task, after.historyObject!)).toString()).entries.at(-1)).toEqual({ revision: 4, paths: [`variants/${variantId}/name`] });
  const afterBytes = await bytes(task.root);
  for (const [path, value] of Object.entries(beforeBytes)) if (path !== 'task.json') expect(afterBytes[path], path).toEqual(value);
  expect(Object.keys(afterBytes).filter(path => !(path in beforeBytes))).toEqual([`objects/${after.historyObject}`]);
});

it.each(['', ' \t\n', '\u3000'])('refuses invalid name %j without changing any canonical bytes', async name => {
  const { project, taskId, variantId } = await setup(); const root = core.openTask(project, taskId).root; const before = await bytes(root);
  await expect(core.applyTransaction(project, rename(taskId, variantId, 1, name))).rejects.toBeDefined();
  expect(await bytes(root)).toEqual(before);
});

it('refuses a missing variant without changing canonical bytes', async () => {
  const { project, taskId } = await setup(); const root = core.openTask(project, taskId).root; const before = await bytes(root);
  await expect(core.applyTransaction(project, rename(taskId, randomUUID(), 1, 'Missing'))).rejects.toMatchObject({ code: 'VARIANT_NOT_FOUND' });
  expect(await bytes(root)).toEqual(before);
});

it('rejects stale rename after unrelated metadata changes and identifies the variant name conflict', async () => {
  const { project, taskId, variantId } = await setup();
  await core.renameTask(project, taskId, 'External task edit', 1);
  const root = core.openTask(project, taskId).root; const before = await bytes(root);
  await expect(core.applyTransaction(project, rename(taskId, variantId, 1, 'Do not overwrite'))).rejects.toMatchObject({ code: 'REVISION_CONFLICT', details: { currentRevision: 2, paths: [`variants/${variantId}/name`] } });
  expect(await bytes(root)).toEqual(before);
});

it.each(['after-object-write', 'before-manifest-rename'] as const)('does not announce or persist rename before the atomic commit at %s', async failAt => {
  const { project, taskId, variantId } = await setup(); const task = core.openTask(project, taskId); const before = await readFile(join(task.root, 'task.json'));
  const events: core.CommittedRevision[] = []; const unsubscribe = core.subscribeCommits(project, event => events.push(event));
  try { await expect(core.applyTransaction(project, rename(taskId, variantId, 1, 'Uncommitted'), { failAt })).rejects.toMatchObject({ code: 'INJECTED_FAILURE' }); }
  finally { unsubscribe(); }
  expect(await readFile(join(task.root, 'task.json'))).toEqual(before); expect(events).toEqual([]);
  expect(await core.applyTransaction(project, rename(taskId, variantId, 1, 'Committed'))).toEqual({ taskId, revision: 2, changedArtboards: [] });
});

it('serializes concurrent renames so only one writer at the same base commits', async () => {
  const { project, taskId, variantId } = await setup();
  const results = await Promise.allSettled(['First', 'Second'].map(name => core.applyTransaction(project, rename(taskId, variantId, 1, name))));
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: { code: 'REVISION_CONFLICT' } });
  const after = await core.readTask(project, taskId); expect(after.taskRevision).toBe(2); expect(['First', 'Second']).toContain(after.variants[0]!.name);
});
