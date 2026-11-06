import { expect, it } from 'vitest';
import * as core from '@designcanvas/core';
import { fixture } from './cli-fixture.js';
import { contextCommands } from '../src/commands/context.js';
import { viewCommands } from '../src/commands/view.js';
import { createViewState } from '../../server/src/view-state.js';

it('reads item-only context without artboard IDs and refuses invented task/node or mixed targets', async () => {
  const f = await fixture(); const project = await core.initializeProject(f.project, { runtimeRoot: f.runtime }); const task = await core.createTask(project, { name: 'Context' });
  const id = crypto.randomUUID(); const item = { id, type: 'text', x: 10, y: 20, width: 300, text: 'A title', style: { fontSize: 24, fontWeight: 'normal', color: '#ffffff', lineHeight: 1.4 } };
  const input = { schemaVersion: 1, taskId: task.taskId };
  // A syntactically valid item lookup must reach the canonical identity check, not require a fake board.
  await expect(contextCommands.context!.execute(project, { ...input, canvasItemId: id })).rejects.toMatchObject({ code: 'CANVAS_ITEM_NOT_FOUND' });
  await core.applyTransaction(project, { ...input, baseTaskRevision: 0, operations: [{ type: 'canvas.item.create', item }] } as any);
  expect(await contextCommands.context!.execute(project, { ...input, canvasItemId: id })).toEqual({ taskId: task.taskId, taskRevision: 1, canvasItem: item });
  await expect(contextCommands.context!.execute(project, { ...input, canvasItemId: id, taskRevision: 0 })).rejects.toMatchObject({ code: 'STALE_TARGET', details: { canvasItemId: id, taskRevision: 1 } });
  for (const target of [{}, { nodeId: id }, { canvasItemId: id, artboardId: crypto.randomUUID() }, { canvasItemId: id, nodeId: id }, { canvasItemId: id, artboardRevision: 0 }]) {
    await expect(contextCommands.context!.execute(project, { ...input, ...target })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  }
});

it('publishes canvas selection separately, validates real identities and rejects deleted live selections', async () => {
  const f = await fixture(); const project = await core.initializeProject(f.project, { runtimeRoot: f.runtime }); const task = await core.createTask(project, { name: 'View' });
  const id = crypto.randomUUID(); const item = { id, type: 'note', x: 0, y: 0, width: 180, text: 'User note', style: { fontSize: 14, fontWeight: 'normal', color: '#5a4a2a', backgroundColor: '#fef4a8', lineHeight: 1.4 } };
  const input = { schemaVersion: 1, taskId: task.taskId }; const context = { viewState: createViewState() };
  await core.applyTransaction(project, { ...input, baseTaskRevision: 0, operations: [{ type: 'canvas.item.create', item }] } as any);
  const state = { selectedNodeIds: [], selectedCanvasItemIds: [id], visibleArtboardIds: [], dirty: false };
  await viewCommands['view set']!.execute(project, { ...input, ...state }, context);
  expect(await viewCommands.view!.execute(project, input, context)).toMatchObject({ ...state, activeArtboardId: null, taskRevision: 1, openCommentCount: 0 });
  await expect(viewCommands['view set']!.execute(project, { ...input, ...state, selectedCanvasItemIds: [crypto.randomUUID()] }, context)).rejects.toMatchObject({ code: 'CANVAS_ITEM_NOT_FOUND' });
  await expect(viewCommands['view set']!.execute(project, { ...input, ...state, selectedCanvasItemIds: [id, id] }, context)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(viewCommands['view set']!.execute(project, { ...input, ...state, selectedNodeIds: [id] }, context)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await core.applyTransaction(project, { ...input, baseTaskRevision: 1, operations: [{ type: 'canvas.item.delete', itemId: id }] } as any);
  await expect(viewCommands.view!.execute(project, input, context)).rejects.toMatchObject({ code: 'CANVAS_ITEM_NOT_FOUND' });
  context.viewState.dispose();
});

it('supports item transactions/context through actual CLI processes offline and live view online', async () => {
  const { startServer, stopServer } = await import('../../server/src/index.js');
  const f = await fixture(); const project = await core.initializeProject(f.project, { runtimeRoot: f.runtime }); const task = await core.createTask(project, { name: 'Process feedback' });
  const input = { schemaVersion: 1, taskId: task.taskId }; const id = crypto.randomUUID();
  const item = { id, type: 'text', x: -3, y: 12, width: 220, text: '<img src=x onerror=alert(1)>', style: { fontSize: 24, fontWeight: 'normal', color: '#ffffff', lineHeight: 1.4 } };
  const created = await f.cli(['transaction', 'apply'], { ...input, baseTaskRevision: 0, operations: [{ type: 'canvas.item.create', item }] });
  expect(created.exitCode).toBe(0); expect(created.envelope.data).toEqual({ taskId: task.taskId, revision: 1, changedArtboards: [] });
  const read = await f.cli(['context'], { ...input, canvasItemId: id });
  expect(read.exitCode).toBe(0); expect(read.envelope.data).toEqual({ taskId: task.taskId, taskRevision: 1, canvasItem: item }); expect(read.stderr).toBe('');
  expect((await f.cli(['context'], input)).envelope.error.code).toBe('INVALID_INPUT');
  await startServer(project);
  try {
    const set = await f.cli(['view', 'set'], { ...input, selectedNodeIds: [], selectedCanvasItemIds: [id], dirty: false });
    expect(set.exitCode).toBe(0);
    expect((await f.cli(['view', '--task', task.taskId])).envelope.data).toMatchObject({ selectedNodeIds: [], selectedCanvasItemIds: [id], activeArtboardId: null });
    const moved = await f.cli(['transaction', 'apply'], { ...input, baseTaskRevision: 1, operations: [{ type: 'canvas.item.patch', itemId: id, path: ['x'], value: 60 }] });
    expect(moved.exitCode).toBe(0); expect((await core.readTask(project, task.taskId)).canvasItems?.[0]?.x).toBe(60);
  } finally { await stopServer(project); }
});
