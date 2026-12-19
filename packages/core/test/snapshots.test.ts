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

it('versions design checkpoints by scope and keeps ordinary snapshot names', async () => {
  const { project, taskId, patch } = await setup();
  const checkpoint = (revision: number, scope: 'canvas' | 'artboard' | 'element', name: string) =>
    core.createSnapshot(project, taskId, name, revision, scope);

  await expect(checkpoint(1, 'canvas', 'Initial dashboard')).resolves.toMatchObject({
    name: 'v1.0.0 · Canvas · Initial dashboard', taskRevision: 1, kind: 'manual',
  });
  await expect(core.createSnapshot(project, taskId, 'v90.1.1 · Elemental · Legacy label', 2)).resolves.toMatchObject({
    name: 'v90.1.1 · Elemental · Legacy label',
  });
  await core.applyTransaction(project, patch(3, 'color', 'red'));
  await expect(checkpoint(4, 'element', 'Adjust overview title contrast')).resolves.toMatchObject({
    name: 'v1.0.1 · Element · Adjust overview title contrast', taskRevision: 4,
  });
  await expect(checkpoint(5, 'artboard', 'Redesign account menu')).resolves.toMatchObject({
    name: 'v1.1.0 · Artboard · Redesign account menu',
  });
  await expect(checkpoint(6, 'element', 'Adjust menu spacing')).resolves.toMatchObject({
    name: 'v1.1.1 · Element · Adjust menu spacing',
  });
  await expect(checkpoint(7, 'canvas', 'Redesign dashboard')).resolves.toMatchObject({
    name: 'v2.0.0 · Canvas · Redesign dashboard',
  });
});

it('seeds each task independently and keeps newer design versions after restoring an older checkpoint', async () => {
  const { project, taskId } = await setup();
  await core.createSnapshot(project, taskId, 'v3.1', 1);
  const first = await core.createSnapshot(project, taskId, 'Redesign account menu', 2, 'artboard');
  expect(first.name).toBe('v1.0.0 · Artboard · Redesign account menu');
  await core.createSnapshot(project, taskId, 'Redesign dashboard', 3, 'canvas');
  await core.restoreSnapshot(project, taskId, first.id, 4);
  await expect(core.createSnapshot(project, taskId, 'Adjust menu spacing', 5, 'element')).resolves.toMatchObject({
    name: 'v2.0.1 · Element · Adjust menu spacing',
  });

  const another = await core.createTask(project, { name: 'Another task' });
  await expect(core.createSnapshot(project, another.taskId, 'Add focus ring', 0, 'element')).resolves.toMatchObject({
    name: 'v1.0.0 · Element · Add focus ring',
  });
});

it('gives concurrent design checkpoints with the same base revision one committed version', async () => {
  const { project, taskId } = await setup();
  await core.createSnapshot(project, taskId, 'Initial dashboard', 1, 'canvas');
  const attempts = await Promise.allSettled([
    core.createSnapshot(project, taskId, 'Adjust spacing', 2, 'element'),
    core.createSnapshot(project, taskId, 'Adjust contrast', 2, 'element'),
  ]);
  expect(attempts).toContainEqual(expect.objectContaining({ status: 'fulfilled', value: expect.objectContaining({ name: expect.stringMatching(/^v1\.0\.1 · Element · /) }) }));
  expect(attempts).toContainEqual(expect.objectContaining({ status: 'rejected', reason: expect.objectContaining({ code: 'REVISION_CONFLICT' }) }));
  await expect(core.createSnapshot(project, taskId, 'Adjust focus', 3, 'element')).resolves.toMatchObject({
    name: 'v1.0.2 · Element · Adjust focus',
  });
});

it('rejects a version snapshot bundled with uncommitted design changes', async () => {
  const { project, taskId, patch } = await setup();
  const before = await core.readTask(project, taskId);
  const transaction = patch(before.taskRevision, 'color', 'red');
  transaction.operations.push({ type: 'snapshot.create', snapshotId: randomUUID(), name: 'Adjust contrast', designScope: 'element' });

  await expect(core.applyTransaction(project, transaction)).rejects.toMatchObject({ code: 'INVALID_TRANSACTION' });
  expect(await core.readTask(project, taskId)).toEqual(before);
});
