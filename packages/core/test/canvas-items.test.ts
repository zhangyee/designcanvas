import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { setup } from './transaction-fixture.js';

const item = (type: 'text' | 'note' = 'note'): core.CanvasItemV1 => ({ id: randomUUID(), type, x: -20, y: 35, width: 180, text: '<script>literal only</script>\nsecond line', style: { fontSize: 14, fontWeight: 'normal', color: '#5a4a2a', backgroundColor: '#fef4a8', lineHeight: 1.4, rotation: -2, paddingX: 16, paddingY: 14 } });
type Op = core.TransactionV1['operations'][number];

it('persists independent canvas identities and safely replays only untouched item properties', async () => {
  const { project, taskId, artboard } = await setup(); const note = item();
  const tx = (baseTaskRevision: number, operations: unknown[]) => core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision, operations: operations as Op[] });
  expect(await tx(1, [{ type: 'canvas.item.create', item: note }])).toEqual({ taskId, revision: 2, changedArtboards: [] });
  await tx(2, [{ type: 'canvas.item.patch', itemId: note.id, path: ['text'], value: 'Edited' }]);
  await tx(2, [{ type: 'canvas.item.patch', itemId: note.id, path: ['x'], value: 123 }]);
  await tx(2, [{ type: 'canvas.item.patch', itemId: note.id, path: ['style', 'color'], value: '#112233' }]);
  await expect(tx(2, [{ type: 'canvas.item.patch', itemId: note.id, path: ['text'], value: 'Overwrite' }])).rejects.toMatchObject({ code: 'REVISION_CONFLICT', details: { currentRevision: 5, paths: [`canvasItems/${note.id}/text`], context: { taskId, canvasItemIds: [note.id] } } });
  await expect(tx(4, [{ type: 'canvas.item.delete', itemId: note.id }])).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  await expect(tx(4, [{ type: 'canvas.item.create', item: item() }])).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  const manifest = await core.readTask(project, taskId);
  expect(manifest.canvasItems).toEqual([{ ...note, text: 'Edited', x: 123, style: { ...note.style, color: '#112233' } }]);
  expect(manifest.variants[0]!.artboards[0]!.id).toBe(artboard.id);
  await tx(5, [{ type: 'canvas.item.delete', itemId: note.id }]);
  await expect(tx(5, [{ type: 'canvas.item.patch', itemId: note.id, path: ['y'], value: 7 }])).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect((await core.readTask(project, taskId)).canvasItems).toEqual([]);
});

it('retains canvas bodies through named/automatic snapshots and task trash without private comments', async () => {
  const { project, taskId, artboard } = await setup(); const note = item();
  const secret = 'PRIVATE comment excluded from design content';
  await core.createComment(project, taskId, { baseRevision: 0, anchor: { artboardId: artboard.id, baseTaskRevision: 1, baseArtboardRevision: 1 }, body: secret });
  const tx = (baseTaskRevision: number, operations: unknown[]) => core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision, operations: operations as Op[] });
  await tx(1, [{ type: 'canvas.item.create', item: note }]);
  const named = await core.createSnapshot(project, taskId, 'With note', 2);
  await tx(3, [{ type: 'canvas.item.patch', itemId: note.id, path: ['text'], value: 'Later' }, { type: 'artboard.replace', artboard }]);
  const automatic = (await core.listSnapshots(project, taskId)).find(snapshot => snapshot.kind === 'automatic' && snapshot.taskRevision === 3)!;
  for (const snapshotId of [named.id, automatic.id]) {
    await core.restoreSnapshot(project, taskId, snapshotId, (await core.readTask(project, taskId)).taskRevision);
    expect((await core.readTask(project, taskId)).canvasItems).toEqual([note]);
  }
  await core.trashTask(project, taskId); expect((await core.restoreTask(project, taskId)).canvasItems).toEqual([note]);
  const bytes = await readFile(join(core.openTask(project, taskId).root, 'task.json'), 'utf8');
  expect(bytes).not.toContain('comments'); expect(bytes).not.toContain(secret);
  for (const snapshot of await core.listSnapshots(project, taskId)) {
    expect(Buffer.from(await core.getObject(core.openTask(project, taskId), snapshot.manifestObject)).toString()).not.toContain(secret);
  }
  expect((await core.readComments(project, taskId)).comments[0]?.body).toBe(secret);
  expect(core.projectArtboard(artboard)).not.toContain('literal only');
});

it('preserves absent extension bytes until mutation and rejects unsafe or unknown item data atomically', async () => {
  const { project, taskId } = await setup(); const taskPath = join(core.openTask(project, taskId).root, 'task.json');
  const before = await readFile(taskPath, 'utf8'); await core.readTask(project, taskId);
  expect(await readFile(taskPath, 'utf8')).toBe(before);
  await core.renameTask(project, taskId, 'Unrelated', 1);
  expect(await readFile(taskPath, 'utf8')).not.toContain('canvasItems');
  const valid = item('text'); valid.text = 'long '.repeat(1000);
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 2, operations: [{ type: 'canvas.item.create', item: valid }] as any });
  const committed = await readFile(taskPath, 'utf8');
  const invalidItems = [{ ...item(), x: Infinity }, { ...item(), width: 0 }, { ...item(), y: NaN }, { ...item(), style: { ...valid.style, color: 'url(javascript:alert(1))' } }, { ...item(), style: { ...valid.style, position: 'fixed' } }, { ...item(), style: { ...valid.style, fontSize: 0 } }, { ...item(), type: 'shape' }, { ...item(), id: valid.id }];
  const invalidOps = invalidItems.map(item => ({ type: 'canvas.item.create', item })).concat([
    { type: 'canvas.item.patch', itemId: randomUUID(), path: ['x'], value: 2 },
    { type: 'canvas.item.delete', itemId: randomUUID() },
    ...[['id'], ['type'], ['style'], ['style', '__proto__'], ['style', 'color', 'x']].map(path => ({ type: 'canvas.item.patch', itemId: valid.id, path, value: '#000000' })),
    { type: 'canvas.item.patch', itemId: valid.id, path: ['width'], value: -1 },
  ] as any);
  for (const operation of invalidOps) await expect(core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 3, operations: [operation] as any })).rejects.toThrow();
  expect(await readFile(taskPath, 'utf8')).toBe(committed);
  const manifest = JSON.parse(committed);
  expect(core.TaskManifestV1Schema.safeParse({ ...manifest, canvasItems: [valid, valid] }).success).toBe(false);
  expect(core.TaskManifestV1Schema.safeParse({ ...manifest, futureField: true }).success).toBe(false);
  // The previous writable V1 shape was strict: the optional extension is deliberately not transparent to it.
  const oldStrict = core.TaskManifestV1Schema.innerType().omit({ canvasItems: true }).strict();
  expect(oldStrict.safeParse(manifest).success).toBe(false);
  expect(await readFile(taskPath, 'utf8')).toBe(committed);
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 3, operations: [{ type: 'canvas.item.patch', itemId: valid.id, path: ['text'], value: '' }] });
  expect((await core.readTask(project, taskId)).canvasItems?.[0]?.text).toBe('');
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 4, operations: [{ type: 'canvas.item.patch', itemId: valid.id, path: ['text'], value: '  \n ' }] });
  expect((await core.readTask(project, taskId)).canvasItems?.[0]?.text).toBe('  \n ');
});

it('serializes concurrent same-item edits and aborts item writes before the canonical commit', async () => {
  const { project, taskId } = await setup(); const note = item();
  const tx = (baseTaskRevision: number, operations: unknown[], options = {}) => core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision, operations: operations as Op[] }, options);
  await tx(1, [{ type: 'canvas.item.create', item: note }]);
  const results = await Promise.allSettled(['First', 'Second'].map(value => tx(2, [{ type: 'canvas.item.patch', itemId: note.id, path: ['text'], value }])));
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter(result => result.status === 'rejected')).toMatchObject([{ reason: { code: 'REVISION_CONFLICT' } }]);
  const before = await core.readTask(project, taskId);
  await expect(tx(3, [{ type: 'canvas.item.delete', itemId: note.id }], { failAt: 'before-manifest-rename' })).rejects.toMatchObject({ code: 'INJECTED_FAILURE' });
  expect(await core.readTask(project, taskId)).toEqual(before);
  const snapshot = await core.createSnapshot(project, taskId, 'Barrier', 3);
  await core.restoreSnapshot(project, taskId, snapshot.id, 4);
  await expect(tx(3, [{ type: 'canvas.item.patch', itemId: note.id, path: ['y'], value: 999 }])).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
});

it('inserts an exact-base restored item at a validated stacking position without truncating invalid indexes', async () => {
  const { project, taskId } = await setup(); const first = item(); const second = item();
  const tx = (baseTaskRevision: number, operations: unknown[]) => core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision, operations: operations as Op[] });
  await tx(1, [{ type: 'canvas.item.create', item: second }]);
  for (const index of [-1, 0.5, 2, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
    await expect(tx(2, [{ type: 'canvas.item.create', item: first, index }])).rejects.toThrow();
  }
  await tx(2, [{ type: 'canvas.item.create', item: first, index: 0 }]);
  expect((await core.readTask(project, taskId)).canvasItems).toEqual([first, second]);
});
