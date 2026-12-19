import { readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { atomicWrite, jsonBytes } from '../src/fsync.js';
import * as core from '../src/index.js';
import { setup } from './transaction-fixture.js';

it('presents a saved design independently of revision bookkeeping and detects real canvas changes', async () => {
  const { project, taskId, patch } = await setup();
  const view = () => core.readTaskView(project, taskId);
  expect((await view()).designVersion).toMatchObject({ status: 'unversioned', label: 'Unversioned', snapshotId: null });
  const first = await core.createSnapshot(project, taskId, 'Initial dashboard', 1, 'canvas');
  expect(await view()).toMatchObject({
    taskRevision: 2,
    designVersion: { status: 'version', label: 'v1.0.0', version: 'v1.0.0', snapshotId: first.id, title: 'Initial dashboard', scope: 'canvas', capturedTaskRevision: 1 },
    designVersions: [{ snapshotId: first.id, version: 'v1.0.0', artboards: 1 }],
  });
  const backup = await core.createSnapshot(project, taskId, 'Before editing', 2);
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 3, operations: [{ type: 'snapshot.pin', snapshotId: backup.id, pinned: true }] });
  expect(await view()).toMatchObject({ taskRevision: 4, designVersion: { status: 'version', snapshotId: first.id } });
  await core.applyTransaction(project, patch(4, 'color', 'red'));
  expect((await core.listTasks(project))[0]?.designVersion).toMatchObject({ status: 'draft', label: 'v1.0.0 · Draft', snapshotId: first.id });
  await core.applyTransaction(project, patch(5, 'color', 'black'));
  expect((await view()).designVersion).toMatchObject({ status: 'version', label: 'v1.0.0' });
});

it('bases restored content and future edits on the restored version, including ordinary backups', async () => {
  const { project, taskId, patch } = await setup();
  const first = await core.createSnapshot(project, taskId, 'Initial dashboard', 1, 'canvas');
  await core.applyTransaction(project, patch(2, 'color', 'red'));
  const second = await core.createSnapshot(project, taskId, 'Increase contrast', 3, 'element');
  await core.restoreSnapshot(project, taskId, first.id, 4);
  const reopened = core.openProject(project.root, { runtimeRoot: project.runtimeRoot });
  const view = () => core.readTaskView(reopened, taskId);
  expect(await view()).toMatchObject({ taskRevision: 5, designVersion: { status: 'version', snapshotId: first.id, label: 'v1.0.0' } });
  await core.applyTransaction(reopened, patch(5, 'color', 'blue'));
  expect((await view()).designVersion).toMatchObject({ status: 'draft', snapshotId: first.id, label: 'v1.0.0 · Draft' });
  const backup = await core.createSnapshot(reopened, taskId, 'Draft backup', 6);
  await core.restoreSnapshot(reopened, taskId, second.id, 7);
  expect((await view()).designVersion).toMatchObject({ status: 'version', snapshotId: second.id, label: 'v1.0.1' });
  await core.restoreSnapshot(reopened, taskId, backup.id, 8);
  expect((await view()).designVersion).toMatchObject({ status: 'draft', snapshotId: first.id, label: 'v1.0.0 · Draft' });
});

it('matches old V1 manifests without rewriting them and tolerates unavailable version captures', async () => {
  const { project, taskId, patch } = await setup();
  const first = await core.createSnapshot(project, taskId, 'Initial dashboard', 1, 'canvas');
  const backup = await core.createSnapshot(project, taskId, 'Legacy backup', 2);
  await core.applyTransaction(project, patch(3, 'color', 'red'));
  await core.createSnapshot(project, taskId, 'Increase contrast', 4, 'element');
  await core.restoreSnapshot(project, taskId, backup.id, 5);
  const task = core.openTask(project, taskId);
  const path = join(task.root, 'task.json');
  const disk = JSON.parse((await readFile(path)).toString());
  delete disk.designVersionBaseId;
  await atomicWrite(project, path, jsonBytes(disk));
  const before = await readFile(path);
  expect((await core.readTaskView(project, taskId)).designVersion).toMatchObject({ status: 'version', snapshotId: first.id, label: 'v1.0.0' });
  expect(await readFile(path)).toEqual(before);
  await unlink(core.taskObjectPath(task, first.manifestObject));
  const after = await core.readTaskView(project, taskId);
  expect(after.designVersion?.status).not.toBe('version');
  const unavailable = after.designVersions?.find(version => version.snapshotId === first.id);
  expect(unavailable).toMatchObject({ version: 'v1.0.0' });
  expect(unavailable).not.toHaveProperty('artboards');
  expect(after.snapshots.some(snapshot => snapshot.id === first.id)).toBe(true);
});
