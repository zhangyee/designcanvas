import { readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { fixture } from './storage-fixture.js';

const now = new Date('2026-10-09T00:00:00.000Z');
it('persists an empty task and finds it after reopening the project', async () => {
  const project = await core.initializeProject(await fixture());
  const task = await core.createTask(project, { name: 'Checkout' });
  expect(task).toMatchObject({ schemaVersion: 1, name: 'Checkout', taskRevision: 0, briefObject: null, nextVariantNumber: 1, variants: [], snapshots: [] });
  expect(core.UuidSchema.safeParse(task.taskId).success).toBe(true);
  expect(await core.listTasks(core.openProject(project.root))).toEqual([{ ...task, designVersion: { status: 'unversioned', label: 'Unversioned', snapshotId: null, version: null } }]);
  expect(await core.readTask(project, task.taskId)).toEqual(task);
});
it('renames atomically with a forward revision and rejects stale rename requests', async () => {
  const project = await core.initializeProject(await fixture());
  const task = await core.createTask(project, { name: 'Checkout' });
  const renamed = await core.renameTask(project, task.taskId, 'Payment', task.taskRevision);
  expect(renamed).toMatchObject({ taskId: task.taskId, name: 'Payment', taskRevision: 1 });
  await expect(core.renameTask(project, task.taskId, 'Stale', 0)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect((await core.readTask(project, task.taskId)).name).toBe('Payment');
  expect((await core.renameTask(project, task.taskId, 'Payment again', 1)).taskRevision).toBe(2);
});
it('moves a task to trash and restores the same id and object bytes', async () => {
  const project = await core.initializeProject(await fixture());
  const task = await core.createTask(project, { name: 'Checkout' });
  const sha = await core.putObject(core.openTask(project, task.taskId), Buffer.from('saved'));
  await core.trashTask(project, task.taskId, now);
  expect(await core.listTasks(project)).toEqual([]);
  expect(await stat(join(project.dataRoot, 'trash', task.taskId))).toBeDefined();
  expect(await core.restoreTask(project, task.taskId)).toEqual(task);
  expect(await core.getObject(core.openTask(project, task.taskId), sha)).toEqual(Buffer.from('saved'));
});
it('retains trash until 30 days and purges only on an explicit call', async () => {
  const project = await core.initializeProject(await fixture());
  const task = await core.createTask(project, { name: 'Checkout' });
  await core.trashTask(project, task.taskId, now);
  const boundary = new Date('2026-11-08T00:00:00.000Z');
  expect(await core.purgeTrash(project, new Date(boundary.getTime() - 1))).toEqual([]);
  await core.initializeProject(project.root);
  expect(await readdir(join(project.dataRoot, 'trash'))).toEqual([task.taskId]);
  expect(await core.purgeTrash(project, boundary)).toEqual([task.taskId]);
  await expect(core.restoreTask(project, task.taskId)).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' });
});
it('allows an explicit task purge before retention expiry without purging another task', async () => {
  const project = await core.initializeProject(await fixture());
  const one = await core.createTask(project, { name: 'One' });
  const two = await core.createTask(project, { name: 'Two' });
  await core.trashTask(project, one.taskId, now);
  await core.trashTask(project, two.taskId, now);
  expect(await core.purgeTrash(project, now, one.taskId)).toEqual([one.taskId]);
  expect((await core.restoreTask(project, two.taskId)).taskId).toBe(two.taskId);
});
it('rejects path traversal, symlinked tasks, and future schemas without changing data', async () => {
  const project = await core.initializeProject(await fixture());
  await expect(core.readTask(project, '../secret')).rejects.toMatchObject({ code: 'INVALID_TASK_ID' });
  const task = await core.createTask(project, { name: 'Checkout' });
  const path = join(core.openTask(project, task.taskId).root, 'task.json');
  await writeFile(path, JSON.stringify({ ...task, schemaVersion: 2 }));
  const before = await readFile(path, 'utf8');
  await expect(core.renameTask(project, task.taskId, 'New', 0)).rejects.toMatchObject({ code: 'SCHEMA_TOO_NEW' });
  expect(await readFile(path, 'utf8')).toBe(before);
  const id = 'a0000000-0000-4000-8000-000000000001';
  await symlink(await fixture(), join(project.dataRoot, 'tasks', id));
  await expect(core.readTask(project, id)).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
});
it('rejects empty task names before persisting them', async () => {
  const project = await core.initializeProject(await fixture());
  await expect(core.createTask(project, { name: '   ' })).rejects.toMatchObject({ code: 'INVALID_TASK_NAME' });
  expect(await core.listTasks(project)).toEqual([]);
});
it('rejects a manifest whose identity disagrees with its directory', async () => {
  const project = await core.initializeProject(await fixture());
  const task = await core.createTask(project, { name: 'Checkout' });
  await writeFile(join(core.openTask(project, task.taskId).root, 'task.json'), JSON.stringify({ ...task, taskId: 'a0000000-0000-4000-8000-000000000001' }));
  await expect(core.readTask(project, task.taskId)).rejects.toMatchObject({ code: 'INVALID_TASK' });
});
