import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { document, setup, readDocument } from './transaction-fixture.js';

it('restores snapshots as forward revisions and never reuses variant numbers', async () => {
  const { project, taskId, patch } = await setup();
  const snapshot = await core.createSnapshot(project, taskId, 'Approved', 1);
  await core.applyTransaction(project, patch(2, 'color', 'red'));
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 3, operations: [{ type: 'variant.create', variantId: randomUUID(), artboards: [document()] }] });
  await expect(core.restoreSnapshot(project, taskId, snapshot.id, 4)).resolves.toMatchObject({ revision: 5 });
  const restored = await core.readTask(project, taskId);
  expect(restored.nextVariantNumber).toBe(3);
  expect(restored.variants).toHaveLength(1);
  expect((await readDocument(project, taskId)).taskRevision).toBe(5);
  expect((await core.listSnapshots(project, taskId)).some(item => item.id === snapshot.id)).toBe(true);
});
it('retains the newest 20 unpinned automatic snapshots plus manual and pinned snapshots', async () => {
  const { project, taskId, artboard } = await setup();
  const manual = await core.createSnapshot(project, taskId, 'Keep', 1);
  const pinned = (await core.listSnapshots(project, taskId))[0]!;
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 2, operations: [{ type: 'snapshot.pin', snapshotId: pinned.id, pinned: true }] });
  for (let revision = 3; revision < 25; revision++) await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: revision, operations: [{ type: 'artboard.replace', artboard }] });
  const snapshots = await core.listSnapshots(project, taskId);
  expect(snapshots.filter(item => item.kind === 'automatic' && !item.pinned)).toHaveLength(20);
  expect(snapshots.some(item => item.id === manual.id)).toBe(true);
  expect(snapshots.some(item => item.id === pinned.id && item.pinned)).toBe(true);
  expect(snapshots.filter(item => item.kind === 'automatic' && !item.pinned)[0]!.taskRevision).toBe(5);
});
it('snapshots before multi-artboard patches and deletion', async () => {
  const { project, taskId, artboard, variantId, patch } = await setup();
  const other = document();
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.create', variantId, artboard: other }] });
  const multi = patch(2, 'color', 'red');
  multi.operations.push({ type: 'node.patch', artboardId: other.id, nodeId: other.nodes[0]!.id, path: ['style', 'color'], value: 'red' });
  await core.applyTransaction(project, multi);
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 3, operations: [{ type: 'artboard.delete', artboardId: artboard.id }] });
  expect((await core.listSnapshots(project, taskId)).map(item => item.taskRevision)).toEqual([0, 2, 3]);
});
