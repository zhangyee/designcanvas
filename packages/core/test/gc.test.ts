import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { setup } from './transaction-fixture.js';
import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

it('collects orphans while preserving current and snapshot objects and recoverable trash', async () => {
  const { project, taskId, patch } = await setup();
  const task = core.openTask(project, taskId);
  const original = (await core.readTask(project, taskId)).variants[0]!.artboards[0]!.object;
  const saved = await core.createSnapshot(project, taskId, 'Saved', 1);
  await core.applyTransaction(project, patch(2, 'color', 'red'));
  const orphan = await core.putObject(task, Buffer.from('orphan'));
  expect((await core.collectGarbage(project, taskId)).removedObjects).toContain(orphan);
  await expect(core.getObject(task, original)).resolves.toBeDefined();
  await expect(core.getObject(task, saved.manifestObject)).resolves.toBeDefined();
  await core.trashTask(project, taskId);
  expect((await core.collectGarbage(project, taskId)).removedObjects).toEqual([]);
  await core.restoreTask(project, taskId);
  await expect(core.restoreSnapshot(project, taskId, saved.id, 3)).resolves.toMatchObject({ revision: 4 });
});
it('removes only recognized orphan staging files and keeps snapshot-only assets', async () => {
  const { project, taskId, artboard } = await setup();
  const task = core.openTask(project, taskId);
  const asset = await core.putObject(task, Buffer.from([137, 80, 78, 71]));
  artboard.projectData.asset = `/assets/${asset}?download=1`;
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard }] });
  delete artboard.projectData.asset;
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 2, operations: [{ type: 'artboard.replace', artboard }] });
  const staging = 'task.json.a0000000-0000-4000-8000-000000000001.tmp';
  await writeFile(join(task.root, staging), 'partial');
  await writeFile(join(task.root, 'objects', '.object-a0000000-0000-4000-8000-000000000001'), 'partial');
  await core.collectGarbage(project, taskId);
  expect(await core.getObject(task, asset)).toEqual(Buffer.from([137, 80, 78, 71]));
  expect(await readdir(task.root)).not.toContain(staging);
  expect(await readdir(join(task.root, 'objects'))).not.toContain('.object-a0000000-0000-4000-8000-000000000001');
});
it('does not retain evicted automatic snapshot bodies through other snapshots', async () => {
  const { project, taskId, artboard } = await setup();
  const first = (await core.listSnapshots(project, taskId))[0]!;
  for (let base = 1; base < 23; base++) {
    artboard.projectData.unique = `content-${base}`;
    await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: base, operations: [{ type: 'artboard.replace', artboard }] });
  }
  await core.collectGarbage(project, taskId);
  await expect(core.getObject(core.openTask(project, taskId), first.manifestObject)).rejects.toMatchObject({ code: 'OBJECT_NOT_FOUND' });
  expect(await core.listSnapshots(project, taskId)).toHaveLength(20);
});
