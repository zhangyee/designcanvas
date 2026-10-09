import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { fixture } from './storage-fixture.js';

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
