import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as core from '../src/index.js';
import * as transactions from '../src/transactions.js';
import { document, setup } from './transaction-fixture.js';
import { assetOperation, paddedPng, png } from '../../../test/fixtures/assets.js';

const inline = 'data:image/png;base64,AAAA';
for (const [name, content] of [
  ['image attribute', `<img src="${inline}">`],
  ['entity attribute', '<img src="d&#97;ta:image/png;base64,AAAA">'],
  ['opaque blob', '<img src="blob:http://127.0.0.1:1234/00000000-0000-4000-8000-000000000001">'],
  ['inline CSS', `<div style="background:url(${inline})"></div>`],
  ['stylesheet', `<style>.x{background:url(${inline})}</style><div class="x"></div>`],
  ['escaped CSS', String.raw`<style>.x{background:url("d\61 ta:image/png;base64,AAAA")}</style><div class="x"></div>`],
  ['custom property', `<style>.x{--image:url(${inline});background:var(--image)}</style><div class="x"></div>`],
  ['control-character entity', '<img src="da&#10;ta:image/png;base64,AAAA">'],
  ['image-set string resource', `<style>.x{background:image-set("${inline}" 1x)}</style><div class="x"></div>`],
  ['escaped image-set resource', String.raw`<style>.x{background:im\61ge-set("d\61 ta:image/png;base64,AAAA" 1x)}</style><div class="x"></div>`],
] as const) it(`rejects unimported ${name} without a canonical commit`, async () => {
  const f = await setup(); const path = join(core.openTask(f.project, f.taskId).root, 'task.json'); const before = await readFile(path);
  const board = document(); const id = board.nodes[0]!.id;
  board.projectData.pages = [{ component: { type: 'wrapper', content: content.replace(/<(img|div)\b/, `<$1 data-dc-id="${id}"`) } }];
  await expect(core.applyTransaction(f.project, { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.create', variantId: f.variantId, artboard: board }] })).rejects.toMatchObject({ code: 'UNIMPORTED_RESOURCE' });
  expect(await readFile(path)).toEqual(before);
  expect((await core.readTask(f.project, f.taskId)).snapshots).toHaveLength(1);
  expect(await core.reachableAssetBytes(core.openTask(f.project, f.taskId), await core.readTask(f.project, f.taskId))).toBe(0);
});

it('rejects inline node patches without changing projections, snapshot reachability or exact asset bytes', async () => {
  const f = await setup(); const task = core.openTask(f.project, f.taskId); const hash = createHash('sha256').update(png).digest('hex');
  await core.applyTransaction(f.project, { ...f.patch(1, 'background', `url(/assets/${hash})`), operations: [assetOperation() as core.TransactionV1['operations'][number], ...f.patch(1, 'background', `url(/assets/${hash})`).operations] });
  await core.createSnapshot(f.project, f.taskId, 'Validated local image', 2);
  const manifestPath = join(task.root, 'task.json'); const projectionPath = join(task.root, 'projections', `${f.artboard.id}.dc.html`); const before = await readFile(manifestPath); const projection = await readFile(projectionPath);
  const unused = paddedPng(1024, 7); const unusedHash = createHash('sha256').update(unused).digest('hex');
  const patch = f.patch(3, 'background', `url(${inline})`);
  await expect(core.applyTransaction(f.project, { ...patch, operations: [assetOperation(unused) as core.TransactionV1['operations'][number], ...patch.operations] })).rejects.toMatchObject({ code: 'UNIMPORTED_RESOURCE' });
  expect(await readFile(manifestPath)).toEqual(before); expect(await readFile(projectionPath)).toEqual(projection);
  expect(await core.reachableAssetBytes(task, await core.readTask(f.project, f.taskId))).toBe(png.length);
  const collected = await core.collectGarbage(f.project, f.taskId);
  expect(collected.removedObjects).toContain(unusedHash); expect(collected.removedObjects).not.toContain(hash);
  expect(await core.getObject(task, hash)).toEqual(png);
});

it('lists newer-schema common fields read-only without normalizing any stored bytes', async () => {
  const f = await setup(); const path = join(core.openTask(f.project, f.taskId).root, 'task.json');
  const newer = { ...await core.readTask(f.project, f.taskId), schemaVersion: 2, future: { opaque: ['preserve', 42] } };
  const bytes = JSON.stringify(newer, null, 3); await writeFile(path, bytes);
  const tasks = await core.listTasks(f.project);
  expect(tasks[0]).toMatchObject({ schemaVersion: 2, taskId: f.taskId, readOnly: true, upgradeNotice: expect.stringMatching(/upgrade/i), variants: newer.variants });
  await expect(core.applyTransaction(f.project, f.patch(1, 'color', 'red'))).rejects.toMatchObject({ code: 'SCHEMA_TOO_NEW' });
  await expect(core.trashTask(f.project, f.taskId)).rejects.toMatchObject({ code: 'SCHEMA_TOO_NEW' });
  expect(await readFile(path, 'utf8')).toBe(bytes);
});

it('reads a safe cached projection without parsing or rewriting future canonical documents', async () => {
  const f = await setup(); const task = core.openTask(f.project, f.taskId); const path = join(task.root, 'task.json');
  const documentBytes = Buffer.from(JSON.stringify({ ...f.artboard, schemaVersion: 2, futureDocument: { preserve: true } }, null, 3));
  const futureObject = await core.putObject(task, documentBytes);
  const newer = { ...await core.readTask(f.project, f.taskId), schemaVersion: 2, futureManifest: { preserve: true } };
  newer.variants[0]!.artboards[0]!.object = futureObject;
  const bytes = JSON.stringify(newer, null, 3); await writeFile(path, bytes);
  const projectionPath = join(task.root, 'projections', `${f.artboard.id}.dc.html`); const cache = (await readFile(projectionPath, 'utf8')) + '<script>window.futureExecuted=true</script><img src="https://remote.test/private">'; await writeFile(projectionPath, cache);
  const view = await core.readTaskView(f.project, f.taskId); expect(view).toMatchObject({ readOnly: true, taskRevision: 1 }); expect(view).not.toHaveProperty('futureManifest');
  const html = await core.ensureArtboardProjection(f.project, f.taskId, f.artboard.id);
  expect(html).toContain('width:800px;height:600px'); expect(html).not.toMatch(/<script|remote\.test|futureExecuted/);
  expect(await readFile(path, 'utf8')).toBe(bytes); expect(await readFile(projectionPath, 'utf8')).toBe(cache); expect(await core.getObject(task, futureObject)).toEqual(documentBytes);
  await expect(core.collectGarbage(f.project, f.taskId)).rejects.toMatchObject({ code: 'SCHEMA_TOO_NEW' });
  await rename(task.root, join(f.project.dataRoot, 'trash', f.taskId));
  await writeFile(join(f.project.dataRoot, 'trash', f.taskId, 'trash.json'), JSON.stringify({ schemaVersion: 1, deletedAt: '2025-01-01T00:00:00.000Z' }), { mode: 0o600 });
  await expect(core.restoreTask(f.project, f.taskId)).rejects.toMatchObject({ code: 'SCHEMA_TOO_NEW' });
  await expect(core.purgeTrash(f.project, new Date('2026-10-10T00:00:00.000Z'), f.taskId)).rejects.toMatchObject({ code: 'SCHEMA_TOO_NEW' });
  expect(await readFile(join(f.project.dataRoot, 'trash', f.taskId, 'task.json'), 'utf8')).toBe(bytes);
});

it('returns the exact renamed manifest even when another writer trashes it before the command response', async () => {
  const f = await setup(); const apply = transactions.applyTransaction;
  const interleave = vi.spyOn(transactions, 'applyTransaction').mockImplementation(async (...args) => {
    const result = await apply(...args);
    await core.trashTask(f.project, f.taskId);
    return result;
  });
  try { expect(await core.renameTask(f.project, f.taskId, 'Committed name', 1)).toMatchObject({ name: 'Committed name', taskRevision: 2 }); }
  finally { interleave.mockRestore(); }
  await expect(core.readTask(f.project, f.taskId)).rejects.toMatchObject({ code: 'TASK_NOT_FOUND' });
  expect((await core.restoreTask(f.project, f.taskId)).name).toBe('Committed name');
});
