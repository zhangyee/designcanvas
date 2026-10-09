import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { setup, readDocument } from './transaction-fixture.js';
import { child } from './transaction-process.js';

it.each(['after-object-write', 'before-manifest-rename'] as const)('keeps the old manifest and objects readable at %s', async failAt => {
  const { project, taskId, patch } = await setup();
  const before = await core.readTask(project, taskId);
  await expect(core.applyTransaction(project, patch(1, 'color', 'red'), { failAt })).rejects.toThrow();
  expect(await core.readTask(core.openProject(project.root), taskId)).toEqual(before);
  expect((await readDocument(project, taskId)).artboardRevision).toBe(1);
  await expect(core.applyTransaction(project, patch(1, 'color', 'green'))).resolves.toMatchObject({ revision: 2 });
});
it.each(['after-object-write', 'before-manifest-rename', 'after-manifest-rename'] as const)('recovers after SIGKILL at %s without manually deleting the lock', async point => {
  const { project, taskId, patch } = await setup();
  const worker = child(project, `await core.applyTransaction(project, ${JSON.stringify(patch(1, 'color', 'red'))}, { onCommitPhase(phase) { if (phase === ${JSON.stringify(point)}) process.kill(process.pid, 'SIGKILL'); } });`);
  expect((await worker.exited).signal).toBe('SIGKILL');
  const expected = point === 'after-manifest-rename' ? 2 : 1;
  expect((await core.readTask(project, taskId)).taskRevision).toBe(expected);
  await expect(core.applyTransaction(project, patch(expected, 'color', 'green'))).resolves.toMatchObject({ revision: expected + 1 });
});
it('reports the durable commit after the manifest rename boundary', async () => {
  const { project, taskId, patch } = await setup();
  await expect(core.applyTransaction(project, patch(1, 'color', 'red'), { failAt: 'after-manifest-rename' })).rejects.toThrow();
  expect((await core.readTask(project, taskId)).taskRevision).toBe(2);
  await expect(core.applyTransaction(project, patch(1, 'color', 'green'))).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
});
