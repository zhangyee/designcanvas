import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { fixture } from './storage-fixture.js';
import { setup } from './transaction-fixture.js';

const brief: core.BriefV1 = { schemaVersion: 1, goal: 'Clear checkout', audience: 'Customers', designType: 'web', target: { width: 800, height: 600 }, artboards: [{ name: 'Checkout', semanticSlot: 'checkout', width: 800, height: 600 }], designSystem: [], assets: [], preserve: [], mayChange: [], contentAssumptions: [], navigation: [], missingAssets: [], confirmed: false };

it('commits briefs as immutable objects and rejects stale or failed writes without changing the reference', async () => {
  const root = await fixture(); const project = await core.initializeProject(root);
  const task = await core.createTask(project, { name: 'Brief' });
  const transaction = (baseTaskRevision: number, value: unknown) => ({ schemaVersion: 1, taskId: task.taskId, baseTaskRevision, operations: [{ type: 'brief.set', brief: value }] }) as unknown as core.TransactionV1;
  expect(await core.applyTransaction(project, transaction(0, brief))).toMatchObject({ revision: 1 });
  const saved = await core.readTask(project, task.taskId);
  const object = async (sha: string) => JSON.parse(Buffer.from(await core.getObject(core.openTask(project, task.taskId), sha)).toString());
  expect(await object(saved.briefObject!)).toEqual(brief);
  await expect(core.applyTransaction(project, transaction(0, { ...brief, confirmed: true }))).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  await expect(core.applyTransaction(project, transaction(1, { ...brief, confirmed: true }), { failAt: 'before-manifest-rename' })).rejects.toMatchObject({ code: 'INJECTED_FAILURE' });
  expect((await core.readTask(project, task.taskId)).briefObject).toBe(saved.briefObject);
  await core.applyTransaction(project, transaction(1, { ...brief, confirmed: true }));
  expect(await object(saved.briefObject!)).toEqual(brief);
  expect(await object((await core.readTask(project, task.taskId)).briefObject!)).toMatchObject({ confirmed: true });
});

it('validates complete brief operations before any canonical change', async () => {
  const root = await fixture(); const project = await core.initializeProject(root); const task = await core.createTask(project, { name: 'Brief' });
  const input = { schemaVersion: 1, taskId: task.taskId, baseTaskRevision: 0, operations: [{ type: 'brief.set', brief: { ...brief, audience: undefined } }] } as unknown as core.TransactionV1;
  await expect(core.applyTransaction(project, input)).rejects.toThrow();
  expect((await core.readTask(project, task.taskId)).taskRevision).toBe(0);
  expect((await core.readTask(project, task.taskId)).briefObject).toBeNull();
});

it('shares the next canvas version with the brief across task writes, re-review, publication, and restore', async () => {
  const { project, taskId, patch } = await setup();
  const view = () => core.readTaskView(project, taskId);
  const write = (baseTaskRevision: number, value: core.BriefV1, designScope?: core.DesignScope, briefReviewId?: string) =>
    core.applyTransaction(project, {
      schemaVersion: 1, taskId, baseTaskRevision,
      operations: [{ type: 'brief.set', brief: value, designScope, briefReviewId }],
    });
  await write(1, { ...brief, confirmed: true });
  const original = await core.createSnapshot(project, taskId, 'Initial canvas', 2, 'canvas');
  expect((await view()).briefVersion).toEqual({ status: 'published', version: 'v1.0.0', scope: 'canvas', snapshotId: original.id });
  for (let revision = 3; revision < 17; revision++) await core.renameTask(project, taskId, `Checkout ${revision}`, revision);

  const draft = { ...brief, goal: 'Review and pay' };
  await expect(write(17, draft, 'canvas')).resolves.toMatchObject({ revision: 18 });
  const initialReview = (await core.readTask(project, taskId)).briefTarget!;
  expect(initialReview).toMatchObject({ version: 'v2.0.0', scope: 'canvas' });
  expect((await view()).designVersion).toMatchObject({ status: 'version', label: 'v1.0.0' });
  const updated = { ...draft, goal: 'Review the order before paying' };
  await write(18, updated);
  const { reviewId } = (await core.readTask(project, taskId)).briefTarget!;
  expect(reviewId).not.toBe(initialReview.reviewId);
  expect((await view()).briefVersion).toEqual({ status: 'draft', version: 'v2.0.0', scope: 'canvas', reviewId });
  await expect(write(19, { ...updated, confirmed: true }, undefined, initialReview.reviewId)).rejects.toMatchObject({ code: 'BRIEF_REVIEW_CONFLICT' });
  await expect(write(19, { ...draft, confirmed: true }, undefined, reviewId)).rejects.toMatchObject({ code: 'BRIEF_REVIEW_CONFLICT' });
  await expect(core.createSnapshot(project, taskId, 'Redesign checkout', 19, 'canvas', reviewId)).rejects.toMatchObject({ code: 'BRIEF_NOT_CONFIRMED' });
  await write(19, { ...updated, confirmed: true }, undefined, reviewId);
  await core.applyTransaction(project, patch(20, 'color', 'red'));
  expect((await view()).designVersion).toMatchObject({ status: 'draft', label: 'v2.0.0 · Draft' });
  const backup = await core.createSnapshot(project, taskId, 'Before delivery', 21);
  await expect(core.createSnapshot(project, taskId, 'Redesign checkout', 22, 'artboard', reviewId)).rejects.toMatchObject({ code: 'BRIEF_VERSION_CONFLICT' });
  await expect(core.createSnapshot(project, taskId, 'Redesign checkout', 22, 'canvas', initialReview.reviewId)).rejects.toMatchObject({ code: 'BRIEF_REVIEW_CONFLICT' });
  const delivery = await core.createSnapshot(project, taskId, 'Redesign checkout', 22, 'canvas', reviewId);
  expect(delivery.name).toBe('v2.0.0 · Canvas · Redesign checkout');
  expect((await view()).briefVersion).toEqual({ status: 'published', version: 'v2.0.0', scope: 'canvas', snapshotId: delivery.id });
  expect((await view()).designVersion).toMatchObject({ status: 'version', label: 'v2.0.0' });
  const task = core.openTask(project, taskId);
  const captured = await core.readSnapshotManifest(task, delivery);
  expect(captured?.briefTarget).toBeUndefined();
  await expect(core.readBriefObject(task, captured!.briefObject!)).resolves.toEqual({ ...updated, confirmed: true });
  await core.restoreSnapshot(project, taskId, backup.id, 23);
  expect((await view()).briefVersion).toMatchObject({ status: 'stale', version: 'v2.0.0' });
  await expect(core.createSnapshot(project, taskId, 'Duplicate delivery', 24, 'canvas', reviewId)).rejects.toMatchObject({ code: 'BRIEF_VERSION_CONFLICT' });
  await core.restoreSnapshot(project, taskId, original.id, 24);
  expect((await view()).briefVersion).toMatchObject({ status: 'published', version: 'v1.0.0', snapshotId: original.id });
});
