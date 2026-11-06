import { expect, it, vi } from 'vitest';
import * as core from '../../core/src/index.js';
import { fixture } from '../../core/test/storage-fixture.js';
import { StudioStore, publishView } from '../src/state/studio-store.js';
import { createStudioClient } from '../src/api/client.js';

async function setup() {
  const root = await fixture(); const project = await core.initializeProject(root, { runtimeRoot: `${root}/runtime` }); const task = await core.createTask(project, { name: 'Item history' });
  const published: any[] = [];
  const client = createStudioClient(async (url, init) => {
    let value: unknown;
    if (url === '/session') value = { taskId: task.taskId, csrf: 'csrf' };
    else if (String(url).endsWith('/manifest')) value = await core.readTask(project, task.taskId);
    else { const body = JSON.parse(String(init?.body));
      if (body.command === 'transaction apply') value = { ok: true, data: await core.applyTransaction(project, body.input) };
      else if (body.command === 'view set') { published.push(body.input); value = { ok: true, data: { ok: true } }; }
      else throw new Error(`Unexpected command ${body.command}`);
    }
    return new Response(JSON.stringify(value));
  });
  const store = new StudioStore(client); await store.load();
  const item = { id: crypto.randomUUID(), type: 'note' as const, x: 5, y: 7, width: 180, text: 'Original', style: { fontSize: 14, fontWeight: 'normal' as const, color: '#5a4a2a', lineHeight: 1.4 } };
  return { store, item, project, taskId: task.taskId, published };
}

it('keeps canvas selection independent and undoes/redoes create, property edits and delete against canonical state', async () => {
  const { store, item, published } = await setup();
  expect(await store.execute([{ type: 'canvas.item.create', item }] as any)).toBe(true);
  store.selectCanvasItems([item.id]);
  expect(store.state.selectedCanvasItemIds).toEqual([item.id]); expect(store.state.selected).toEqual([]);
  await publishView(store, { visibleArtboardIds: [] }); expect(published[0]).toMatchObject({ selectedCanvasItemIds: [item.id], selectedNodeIds: [] });
  await store.undo(); expect((store.state.manifest as any).canvasItems).toEqual([]);
  await store.redo(); expect((store.state.manifest as any).canvasItems).toEqual([item]);
  expect(await store.execute([{ type: 'canvas.item.patch', itemId: item.id, path: ['text'], value: 'First' }, { type: 'canvas.item.patch', itemId: item.id, path: ['text'], value: 'Second' }, { type: 'canvas.item.patch', itemId: item.id, path: ['style', 'color'], value: '#112233' }, { type: 'canvas.item.patch', itemId: item.id, path: ['style', 'backgroundColor'], value: '#ffbbcc' }, { type: 'canvas.item.patch', itemId: item.id, path: ['x'], value: 40 }])).toBe(true);
  await store.undo(); expect((store.state.manifest as any).canvasItems).toEqual([item]);
  await store.redo(); expect((store.state.manifest as any).canvasItems[0]).toMatchObject({ text: 'Second', x: 40, style: { color: '#112233' } });
  await store.execute([{ type: 'canvas.item.delete', itemId: item.id }] as any); expect((store.state as any).selectedCanvasItemIds).toEqual([]);
  await store.undo(); expect((store.state.manifest as any).canvasItems[0]).toMatchObject({ id: item.id, text: 'Second' });
  await store.redo(); expect((store.state.manifest as any).canvasItems).toEqual([]);
});

it('captures gesture revision and rejects a stale text draft after item-only SSE refresh', async () => {
  const { store, item, project, taskId } = await setup();
  await store.execute([{ type: 'canvas.item.create', item }] as any); const base = store.state.manifest!.taskRevision;
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: base, operations: [{ type: 'canvas.item.patch', itemId: item.id, path: ['text'], value: 'Remote' }] } as any);
  store.receive({ revision: base + 1, changedArtboards: [] });
  await vi.waitFor(() => expect(store.state.manifest!.taskRevision).toBe(base + 1));
  expect(await store.execute([{ type: 'canvas.item.patch', itemId: item.id, path: ['text'], value: 'Stale' }] as any, true, base)).toBe(false);
  expect((store.state.manifest as any).canvasItems[0].text).toBe('Remote'); expect(store.state.canUndo).toBe(false);
});

it('preserves an agent text edit when a captured-base UI move rebases without SSE and Undo is attempted', async () => {
  const { store, item, project, taskId } = await setup();
  await store.execute([{ type: 'canvas.item.create', item }]); const base = store.state.manifest!.taskRevision;
  expect(store.state.canUndo).toBe(true);
  store.begin();
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: base, operations: [{ type: 'canvas.item.patch', itemId: item.id, path: ['text'], value: 'Agent text' }] });
  // No remote SSE is delivered: the commit revision alone must invalidate the pre-gesture inverse.
  expect(await store.end([{ type: 'canvas.item.patch', itemId: item.id, path: ['x'], value: 90 }])).toBe(true);
  expect(store.state.manifest!.taskRevision).toBe(base + 2);
  expect(store.state.manifest!.canvasItems?.[0]).toMatchObject({ text: 'Agent text', x: 90 });
  expect(store.state.canUndo).toBe(false);
  await store.undo();
  expect((await core.readTask(project, taskId)).canvasItems?.[0]).toMatchObject({ text: 'Agent text', x: 90 });
});

it.each(['patch-first', 'delete-first', 'delete-both'])('preserves item stacking order when Undo restores %s', async change => {
  const { store, item } = await setup(); const second = { ...item, id: crypto.randomUUID(), text: 'Second overlapping note' };
  await store.execute([{ type: 'canvas.item.create', item }, { type: 'canvas.item.create', item: second }]);
  const operations: core.TransactionV1['operations'] = change === 'patch-first'
    ? [{ type: 'canvas.item.patch', itemId: item.id, path: ['x'], value: 99 }]
    : [{ type: 'canvas.item.delete', itemId: item.id }, ...(change === 'delete-both' ? [{ type: 'canvas.item.delete' as const, itemId: second.id }] : [])];
  await store.execute(operations);
  await store.undo(); expect(store.state.manifest!.canvasItems).toEqual([item, second]);
  await store.redo(); expect(store.state.manifest!.canvasItems?.map(item => item.id)).toEqual(change === 'patch-first' ? [item.id, second.id] : change === 'delete-first' ? [second.id] : []);
});
