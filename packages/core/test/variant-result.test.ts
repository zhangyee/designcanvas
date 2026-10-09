import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { document } from './transaction-fixture.js';
import { fixture } from './storage-fixture.js';

it('captures committed variant results under the lock while a queued restoration removes the new variant', async () => {
  const root = await fixture(); const project = await core.initializeProject(root);
  const task = await core.createTask(project, { name: 'Variant' });
  const snapshot = await core.createSnapshot(project, task.taskId, 'Empty', 0);
  const variantId = randomUUID(); const artboard = document();
  let restoration: Promise<core.CommitResult> | undefined;
  const result = await core.applyTransaction(project, { schemaVersion: 1, taskId: task.taskId, baseTaskRevision: 1, operations: [{ type: 'variant.create', variantId, artboards: [artboard] }] }, { onCommitPhase(phase) {
    if (phase === 'after-manifest-rename') restoration = core.restoreSnapshot(project, task.taskId, snapshot.id, 2);
  } });
  expect(await restoration).toMatchObject({ revision: 3 });
  expect((await core.readTask(project, task.taskId)).variants).toEqual([]);
  const creation = (result as core.CommitResult & { createdVariants?: core.TaskManifestV1['variants'] }).createdVariants;
  expect(creation).toEqual([{ id: variantId, number: 1, name: 'Variant #1', artboards: [{ id: artboard.id, name: 'Page', semanticSlot: 'page', object: expect.stringMatching(/^[a-f0-9]{64}$/) }] }]);
});

it('keeps creation information operation-scoped and detached from later task state', async () => {
  const root = await fixture(); const project = await core.initializeProject(root);
  const task = await core.createTask(project, { name: 'Variant' }); const variantId = randomUUID();
  const result = await core.applyTransaction(project, { schemaVersion: 1, taskId: task.taskId, baseTaskRevision: 0, operations: [{ type: 'variant.create', variantId, artboards: [] }] });
  const creation = (result as core.CommitResult & { createdVariants?: core.TaskManifestV1['variants'] }).createdVariants;
  expect(creation?.[0]).toMatchObject({ id: variantId, number: 1 });
  creation![0]!.name = 'Mutated caller result';
  expect((await core.readTask(project, task.taskId)).variants[0]!.name).toBe('Variant #1');
  const rename = await core.applyTransaction(project, { schemaVersion: 1, taskId: task.taskId, baseTaskRevision: 1, operations: [{ type: 'task.rename', name: 'Rename' }] });
  expect(rename).toEqual({ taskId: task.taskId, revision: 2, changedArtboards: [] });
});
