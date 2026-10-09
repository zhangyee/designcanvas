import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { setup, readDocument, document } from './transaction-fixture.js';

it('patches only rendered canonical nodes, never orphan metadata or plugin records', async () => {
  const { project, taskId, artboard, patch } = await setup();
  const id = artboard.nodes[0]!.id;
  for (const projectData of [
    { pages: [], assets: [{ id, style: {} }] },
    { pages: [{ component: { type: 'wrapper', components: [] } }], plugin: { attributes: { 'data-dc-id': id }, style: {} } },
    { pages: [{ component: { tagName: 'script', attributes: { 'data-dc-id': id }, components: [] } }] },
  ]) {
    const current = await core.readTask(project, taskId);
    await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: current.taskRevision, operations: [{ type: 'artboard.replace', artboard: { ...artboard, projectData } }] });
    const base = current.taskRevision + 1;
    await expect(core.applyTransaction(project, patch(base, 'color', 'red'))).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    const metadataPatch = patch(base, 'color', 'red');
    Object.assign(metadataPatch.operations[0]!, { path: ['locked'], value: true });
    await expect(core.applyTransaction(project, metadataPatch)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect((await core.readTask(project, taskId)).taskRevision).toBe(base);
  }
});

it('reorders only an exact variant permutation without losing stable references', async () => {
  const { project, taskId, artboard, variantId } = await setup();
  const second = document();
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.create', variantId, artboard: second }] });
  const tx = (artboardIds: string[]) => ({ schemaVersion: 1 as const, taskId, baseTaskRevision: 2, operations: [{ type: 'artboard.reorder', variantId, artboardIds }] }) as core.TransactionV1;
  for (const ids of [[second.id], [second.id, second.id], [second.id, document().id]]) await expect(core.applyTransaction(project, tx(ids))).rejects.toThrow();
  await core.applyTransaction(project, tx([second.id, artboard.id]));
  const manifest = await core.readTask(project, taskId);
  expect(manifest.variants[0]!.artboards.map(board => board.id)).toEqual([second.id, artboard.id]);
  expect(manifest.snapshots.at(-1)).toMatchObject({ kind: 'automatic', taskRevision: 2 });
});

it('commits immutable artboard state and replays only untouched fields', async () => {
  const { project, taskId, artboard, patch } = await setup();
  expect(await core.applyTransaction(project, patch(1, 'color', 'red'))).toEqual({ taskId, revision: 2, changedArtboards: [artboard.id] });
  await expect(core.applyTransaction(project, patch(1, 'padding', '12px'))).resolves.toMatchObject({ revision: 3 });
  await expect(core.applyTransaction(project, patch(1, 'color', 'blue'))).rejects.toMatchObject({ code: 'REVISION_CONFLICT', details: { currentRevision: 3, paths: [`artboards/${artboard.id}/nodes/${artboard.nodes[0]!.id}/style/color`], context: { taskId, artboardIds: [artboard.id] } } });
  expect((await readDocument(project, taskId)).artboardRevision).toBe(3);
});
it('rejects changed-then-reverted properties, ancestor patches, structural patches and future bases', async () => {
  const { project, patch } = await setup();
  await core.applyTransaction(project, patch(1, 'color', 'red'));
  await core.applyTransaction(project, patch(2, 'color', 'black'));
  await expect(core.applyTransaction(project, patch(1, 'color', 'blue'))).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  const ancestor = patch(1, 'color', 'blue');
  ancestor.operations[0] = { ...ancestor.operations[0]!, type: 'node.patch', artboardId: (ancestor.operations[0] as { artboardId: string }).artboardId, nodeId: (ancestor.operations[0] as { nodeId: string }).nodeId, path: ['style'], value: { color: 'blue' } };
  await expect(core.applyTransaction(project, ancestor)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  const structural = patch(3, 'color', 'blue');
  (structural.operations[0] as { path: string[] }).path = ['components'];
  await expect(core.applyTransaction(project, structural)).rejects.toMatchObject({ code: 'INVALID_PATCH_PATH' });
  await expect(core.applyTransaction(project, patch(99, 'color', 'blue'))).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
});
it('rejects stale whole-artboard replacements, deleted targets and unsafe paths without writes', async () => {
  const { project, taskId, artboard, patch } = await setup();
  await core.applyTransaction(project, patch(1, 'color', 'red'));
  await expect(core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard }] })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  const unsafe = patch(2, '__proto__', 'bad');
  await expect(core.applyTransaction(project, unsafe)).rejects.toMatchObject({ code: 'INVALID_PATCH_PATH' });
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 2, operations: [{ type: 'artboard.delete', artboardId: artboard.id }] });
  await expect(core.applyTransaction(project, patch(2, 'padding', '2px'))).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  expect((await core.readTask(project, taskId)).taskRevision).toBe(3);
});
it('validates all operations and the final quota before the commit point', async () => {
  const { project, taskId, artboard, patch, variantId } = await setup();
  const invalid = patch(1, 'color', 'red');
  invalid.operations.push({ type: 'artboard.delete', artboardId: document().id });
  await expect(core.applyTransaction(project, invalid)).rejects.toThrow();
  await expect(core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: Array.from({ length: 30 }, () => ({ type: 'artboard.create' as const, variantId, artboard: document() })) })).rejects.toMatchObject({ code: 'ARTBOARD_QUOTA_EXCEEDED' });
  expect((await core.readTask(project, taskId)).taskRevision).toBe(1);
  expect((await readDocument(project, taskId)).id).toBe(artboard.id);
});
it('preserves stable identity when patching attributes and rejects structural values in content', async () => {
  const { project, taskId, patch } = await setup();
  for (const [path, value] of [[['attributes'], { 'data-dc-id': document().id }], [['content'], { components: [] }]] as const) {
    const transaction = patch(1, 'color', 'red');
    const operation = transaction.operations[0]!;
    if (operation.type !== 'node.patch') throw new Error('fixture');
    operation.path = [...path]; operation.value = structuredClone(value) as core.JsonValue;
    await expect(core.applyTransaction(project, transaction)).rejects.toMatchObject({ code: 'INVALID_PATCH_PATH' });
  }
  expect((await core.readTask(project, taskId)).taskRevision).toBe(1);
});
it('rejects replay when compact proof history has expired', async () => {
  const { project, taskId, patch } = await setup();
  for (let base = 1; base < 103; base++) await core.renameTask(project, taskId, `Name ${base}`, base);
  await expect(core.applyTransaction(project, patch(1, 'color', 'blue'))).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
  await expect(core.applyTransaction(project, patch(100, 'color', 'blue'))).resolves.toMatchObject({ revision: 104 });
});
it('writes changed projections before manifest commit and aborts on renderer failure', async () => {
  const { project, taskId, patch, artboard } = await setup();
  const { readFile } = await import('node:fs/promises');
  const { join } = await import('node:path');
  await core.applyTransaction(project, patch(1, 'color', 'red'), { projectArtboard: core.projectArtboard, async onCommitPhase(phase) {
    if (phase === 'before-manifest-rename') {
      expect((await core.readTask(project, taskId)).taskRevision).toBe(1);
      const html = await readFile(join(core.openTask(project, taskId).root, 'projections', `${artboard.id}.dc.html`), 'utf8');
      expect(html).toContain('color:red'); expect(html).toContain('data-dc-task-revision="2"');
    }
  } });
  await expect(core.applyTransaction(project, patch(2, 'color', 'blue'), { projectArtboard() { throw new Error('renderer failed'); } })).rejects.toThrow('renderer failed');
  expect((await core.readTask(project, taskId)).taskRevision).toBe(2);
});
