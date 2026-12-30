import { randomUUID } from 'node:crypto';
import { applyTransaction, ensureArtboardProjection, importArtboardHtml, readTask } from '@designcanvas/core';
import { expect, it, vi } from 'vitest';
import { setup } from '../../core/test/transaction-fixture.js';
import { Drawings } from '../src/drawing.js';

async function fixture(html = '<header>Original</header>') {
  const { project, taskId } = await setup();
  const board = importArtboardHtml({ name: 'Live', semanticSlot: 'page', width: 800, height: 600, html });
  const { revision } = await applyTransaction(project, {
    schemaVersion: 1, taskId, baseTaskRevision: 1,
    operations: [{ type: 'variant.create', variantId: randomUUID(), artboards: [board] }],
  });
  const drafts = new Drawings();
  const drawingId = randomUUID();
  const send = (type: string, fields = {}) => drafts.process(project, { taskId, drawingId, type, ...fields });
  const begin = { artboardId: board.id, baseTaskRevision: revision };
  return { project, taskId, drafts, drawingId, send, begin, revision, board };
}

it('keeps the active draft intact on an old stop, another begin, or an incomplete finish', async () => {
  const { project, taskId, drafts, drawingId, send, begin, revision } = await fixture();
  try {
    await send('begin', { ...begin, continuous: true, expectedCount: 2 });
    await send('append', { index: 0, html: '<div>First</div>' });
    expect(drafts.cancel(taskId, { drawingId: randomUUID() })).toBe(false);
    await expect(send('begin', { ...begin, drawingId: randomUUID() })).rejects.toMatchObject({ code: 'DRAW_BUSY' });
    await expect(send('finish', { count: 1 })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect((await readTask(project, taskId)).taskRevision).toBe(revision);
    await send('append', { index: 1, html: '<div>Second</div>' });
    const delta = drafts.snapshot(taskId, { drawingId, count: 1 });
    expect(delta).toMatchObject({ offset: 1, parts: [expect.stringContaining('Second')] });
    await expect(send('append', { index: 2, html: '<div>Extra</div>' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    drafts.acknowledge(taskId, { drawingId, count: 2 });
    await expect(send('finish', { count: 2 })).resolves.toMatchObject({ revision: revision + 1 });
    expect(drafts.snapshot(taskId)).toBeNull();
  } finally { drafts.dispose(); }
});

it('interrupts a pending direct preview receipt on cancellation', async () => {
  const { taskId, drafts, drawingId, send, begin } = await fixture();
  try {
    await send('begin', begin);
    const pending = send('append', { index: 0, html: '<div>Draft</div>' });
    expect(drafts.cancel(taskId, { drawingId })).toBe(true);
    await expect(pending).rejects.toMatchObject({ code: 'DRAW_STALE' });
    await expect(send('finish', { count: 1 })).rejects.toMatchObject({ code: 'DRAW_STALE' });
  } finally { drafts.dispose(); }
});

it('expires an idle draft even if the client polls for cancellation', async () => {
  const { taskId, drafts, send, begin } = await fixture();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    await send('begin', begin);
    vi.advanceTimersByTime(179_999);
    await expect(send('check')).resolves.toEqual({ active: true });
    vi.advanceTimersByTime(1);
    await expect(send('check')).rejects.toMatchObject({ code: 'DRAW_STALE' });
    expect(drafts.snapshot(taskId)).toBeNull();
  } finally { drafts.dispose(); vi.useRealTimers(); }
});

it('reserves the task before creating a board and retains just the saved header on early stop', async () => {
  const { taskId, project, drafts, send, drawingId, revision } = await fixture();
  const variantId = (await readTask(project, taskId)).variants[0]!.id;
  const artboard = { name: 'Records', semanticSlot: 'records', width: 390, height: 844, html: '<header>Records</header>', canvasGroup: 'Health' };
  const input = { variantId, artboard, baseTaskRevision: revision };
  try {
    const starting = send('create', input);
    await expect(send('create', { ...input, drawingId: randomUUID() })).rejects.toMatchObject({ code: 'DRAW_BUSY' });
    await expect(starting).resolves.toMatchObject({ baseTaskRevision: revision + 1 });
    expect(drafts.snapshot(taskId)).toMatchObject({ drawingId, parts: [], baseTaskRevision: revision + 1 });
    await expect(send('create', { ...input, baseTaskRevision: revision + 1, drawingId: randomUUID() })).rejects.toMatchObject({ code: 'DRAW_BUSY' });
    expect(drafts.cancel(taskId, { drawingId })).toBe(true);
    expect(drafts.recent(taskId)).toEqual([]);
    await expect(send('create', input)).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    const task = await readTask(project, taskId);
    expect(task.taskRevision).toBe(revision + 1);
    expect(task.variants[0]!.artboards).toHaveLength(2);
  } finally { drafts.dispose(); }
});

it('validates the plan before creating a board and sends it only with full snapshots', async () => {
  const { project, taskId, drafts, drawingId, send, begin, revision } = await fixture();
  const variantId = (await readTask(project, taskId)).variants[0]!.id;
  const region = { x: 20, y: 100, width: 350, height: 120 };
  const regions = [region, { ...region, y: 240, blocks: 2 }];
  try {
    await expect(send('create', {
      variantId, baseTaskRevision: revision, regions,
      artboard: { name: 'Small', semanticSlot: 'small', width: 390, height: 350, html: '<header>Small</header>' },
    })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect((await readTask(project, taskId)).taskRevision).toBe(revision);
    for (const invalid of [
      { regions, expectedCount: 2 }, { regions: [{ ...region, width: 0 }] },
      { regions: [region, { ...region, blocks: 128 }] }, { regions: [{ ...region, x: 500 }] },
    ]) {
      await expect(send('begin', { ...begin, ...invalid })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    }
    await send('begin', { ...begin, continuous: true, regions });
    await send('append', { index: 0, html: '<section>Hero</section>' });
    expect(drafts.snapshot(taskId)).toMatchObject({ expectedCount: 3, regions: [{ ...region, blocks: 1 }, regions[1]] });
    expect(drafts.snapshot(taskId, { drawingId, count: 1 })).not.toHaveProperty('regions');
    await send('append', { index: 1, html: '<section>Title</section>' });
    await expect(send('finish', { count: 2 })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await send('append', { index: 2, html: '<section>Content</section>' });
    drafts.acknowledge(taskId, { drawingId, count: 3 });
    await expect(send('finish', { count: 3 })).resolves.toMatchObject({ revision: revision + 1 });
    expect(drafts.snapshot(taskId)).toBeNull();
  } finally { drafts.dispose(); }
});

it('keeps failed edits out of the draft and commits sanitized text and inline style changes only once', async () => {
  const { drafts, send, begin, board, taskId, project, revision, drawingId } = await fixture('<div><b style="color:red;padding:8px">Old</b></div><p>Unchanged</p>');
  const [container, label, sibling] = board.nodes;
  const nodeId = label!.id;
  const projectHtml = () => ensureArtboardProjection(project, taskId, board.id);
  try {
    await send('begin', { ...begin, mode: 'edit', continuous: true });
    for (const edit of [
      { nodeId, style: {} },
      { nodeId, text: 'Leak', style: { color: 'url(https://invalid.example)' } },
      { nodeId, style: { padding: '10px;color:red' } },
      { nodeId, html: '<span>one</span><span>two</span>' },
      { nodeId: container!.id, text: 'Do not erase children' },
    ]) await expect(send('edit', { index: 0, edit })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(send('edit', { index: 0, edit: { nodeId: randomUUID(), text: 'Stale' } })).rejects.toMatchObject({ code: 'STALE_TARGET' });
    await expect(send('edit', { index: 0, edit: { nodeId, html: `<div><b data-dc-id="${sibling!.id}">Duplicate</b></div>` } })).rejects.toMatchObject({ code: 'INVALID_NODE_ID' });
    expect(drafts.snapshot(taskId)?.parts).toHaveLength(0);
    await send('edit', { index: 0, edit: { nodeId, style: { color: '#135', padding: null } } });
    await send('edit', { index: 1, edit: { nodeId: sibling!.id, text: '<script>hello</script>' } });
    expect(drafts.snapshot(taskId, { drawingId, count: 1 })).toMatchObject({ mode: 'edit', offset: 1, parts: [{ nodeId: sibling!.id, text: '<script>hello</script>' }] });
    expect(await projectHtml()).toContain('Unchanged');
    drafts.acknowledge(taskId, { drawingId, count: 2 });
    expect(await send('finish', { count: 2 })).toMatchObject({ revision: revision + 1 });
    const html = await projectHtml();
    expect(html).toContain('Old');
    expect(html).toContain('color:#135');
    expect(html).not.toContain('padding:8px');
    expect(html).toContain('&lt;script&gt;hello&lt;/script&gt;');
    expect(html).not.toContain('Leak');
  } finally { drafts.dispose(); }
});

it('prevents stale edit streams from overwriting a concurrent revision', async () => {
  const { drafts, send, begin, board, taskId, project, revision, drawingId } = await fixture();
  try {
    await send('begin', { ...begin, mode: 'edit', continuous: true });
    const nodeId = board.nodes[0]!.id;
    await send('edit', { index: 0, edit: { nodeId, text: 'Uncommitted' } });
    drafts.acknowledge(taskId, { drawingId, count: 1 });
    await applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: revision, operations: [
      { type: 'node.patch', artboardId: board.id, nodeId, path: ['style', 'color'], value: 'blue' },
    ] });
    await expect(send('finish', { count: 1 })).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(drafts.snapshot(taskId)).toBeNull();
    const html = await ensureArtboardProjection(project, taskId, board.id);
    expect(html).toContain('color:blue');
    expect(html).not.toContain('Uncommitted');
  } finally { drafts.dispose(); }
});

it('keeps locked descendants intact when revising a surrounding component', async () => {
  const { drafts, send, begin, board } = await fixture('<section><b data-dc-locked="true"><i>Protected</i></b></section>');
  try {
    await send('begin', { ...begin, mode: 'edit', continuous: true });
    for (const edit of [
      { nodeId: board.nodes[0]!.id, html: '<header>Replacement</header>' },
      { nodeId: board.nodes[0]!.id, remove: true },
      { nodeId: board.nodes[1]!.id, style: { margin: '0' } },
      { nodeId: board.nodes[2]!.id, text: 'Changed' },
    ]) await expect(send('edit', { index: 0, edit })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(await send('cancel')).toEqual({ cancelled: true });
  } finally { drafts.dispose(); }
});
