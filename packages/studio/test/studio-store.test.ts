import { expect, it, vi } from 'vitest';
import { StudioStore } from '../src/state/studio-store.js';
import { createStudioClient } from '../src/api/client.js';
import { board } from './editing-fixture.js';
it.each([false, true])('reconciles every changed object when local response overtakes remote SSE (existing history: %s)', async existingHistory => {
  const a = board(); const b = board(); b.name = 'B'; let revision = 1;
  const documents = { [a.id]: a, [b.id]: b }; let release = () => {}; let gate: Promise<void> | undefined; let commits = 0;
  const client = createStudioClient(async (url, init) => {
    let value: unknown;
    if (url === '/session') value = { taskId: 'task', csrf: 'csrf' };
    else if (String(url).endsWith('/manifest')) value = { schemaVersion: 1, taskId: 'task', taskRevision: revision, name: 'Task', variants: [{ id: 'variant', number: 1, name: 'Variant', artboards: [a, b].map(document => ({ id: document.id, name: documents[document.id]!.name, object: `${document.id}:${revision}` })) }] };
    else { const body = JSON.parse(String(init?.body));
      if (body.command === 'transaction apply') {
        if (existingHistory && commits++ === 0) revision = 2;
        else { revision = existingHistory ? 4 : 3; documents[b.id] = { ...b, name: 'Remote B', taskRevision: revision - 1 }; gate = new Promise<void>(resolve => { release = resolve; }); }
        value = { ok: true, data: { revision, changedArtboards: [a.id] } };
      }
      else { if (body.input.artboardId === b.id && gate) await gate; value = { ok: true, data: { artboard: documents[body.input.artboardId] } }; }
    }
    return new Response(JSON.stringify(value));
  });
  const store = new StudioStore(client); await store.load();
  if (existingHistory) { await store.execute([{ type: 'node.patch', artboardId: a.id, nodeId: a.nodes[0]!.id, path: ['style', 'left'], value: '10px' }]); expect(store.state.canUndo).toBe(true); }
  const saving = store.execute([{ type: 'node.patch', artboardId: a.id, nodeId: a.nodes[0]!.id, path: ['style', 'left'], value: '20px' }]);
  await vi.waitFor(() => expect(revision).toBe(existingHistory ? 4 : 3));
  expect(() => store.begin()).toThrow('CONTEXT_REFRESHING'); release(); await saving;
  store.receive({ revision: revision - 1, changedArtboards: [b.id] });
  expect(store.state.artboards[b.id]!.name).toBe('Remote B');
  expect(store.state.projectionVersions[b.id]).toBe(revision); expect(store.state.canUndo).toBe(false);
});
it('blocks gestures while an SSE revision is loading so old state cannot use a newer base', async () => {
  let document = board(); let revision = 1; let release = () => {};
  let gate: Promise<void> | undefined;
  const client = createStudioClient(async (url) => {
    if (String(url).endsWith('/manifest') && gate) await gate;
    const value = url === '/session' ? { taskId: 'task', csrf: 'csrf' } : String(url).endsWith('/manifest') ? { schemaVersion: 1, taskId: 'task', taskRevision: revision, name: 'Task', variants: [{ id: 'variant', number: 1, name: 'Variant', artboards: [{ id: document.id, name: document.name, object: String(revision) }] }] } : { ok: true, data: { artboard: document } };
    return new Response(JSON.stringify(value));
  });
  const store = new StudioStore(client); await store.load();
  gate = new Promise<void>(resolve => { release = resolve; }); revision = 2; document = { ...document, name: 'Remote name', taskRevision: 2 };
  store.receive({ revision: 2, changedArtboards: [document.id] });
  expect(() => store.begin()).toThrow('CONTEXT_REFRESHING');
  expect(store.state.active!.name).toBe('Page'); release();
  await vi.waitFor(() => expect(store.state.active!.name).toBe('Remote name'));
  expect(store.state.pending).toBe(false);
});
it('keeps refresh failure separate from connection and historical errors until canonical refresh succeeds', async () => {
  let document = board(); let revision = 1; let rejectContext = false; let gate: Promise<void> | undefined; let release = () => {};
  const client = createStudioClient(async url => {
    if (String(url).endsWith('/manifest') && gate) await gate;
    if (String(url) === '/commands' && rejectContext) return new Response(JSON.stringify({ error: { message: 'Refresh unavailable' } }), { status: 503 });
    const value = url === '/session' ? { taskId: 'task', csrf: 'csrf' } : String(url).endsWith('/manifest') ? { schemaVersion: 1, taskId: 'task', taskRevision: revision, name: 'Task', variants: [{ id: 'variant', number: 1, name: 'Variant', artboards: [{ id: document.id, name: document.name, object: String(revision) }] }] } : { ok: true, data: { artboard: document } };
    return new Response(JSON.stringify(value));
  });
  const store = new StudioStore(client); await store.load();
  revision = 2; document = { ...document, name: 'Recovered', taskRevision: 2 }; rejectContext = true;
  store.receive({ revision, changedArtboards: [document.id] }); await vi.waitFor(() => expect(store.state.pending).toBe(false));
  expect(store.state.refreshFailed).toBe(true); expect(store.state.active!.name).toBe('Page');
  store.connection('saved'); expect(store.state.status).toBe('saved'); expect(store.state.refreshFailed).toBe(true);
  // A failed retry of the very same event must remain unavailable.
  await store.reconnect(); await vi.waitFor(() => expect(store.state.pending).toBe(false)); expect(store.state.refreshFailed).toBe(true);
  rejectContext = false; gate = new Promise<void>(resolve => { release = resolve; });
  const reconnect = store.reconnect(); expect(store.state.refreshFailed).toBe(true); release(); await reconnect;
  await vi.waitFor(() => expect(store.state.active!.name).toBe('Recovered'));
  expect(store.state.refreshFailed).toBe(false); expect(store.state.artboards[document.id]!.taskRevision).toBe(2); expect(store.state.error).toBe('Refresh unavailable');
  store.connection('offline'); expect(store.state.refreshFailed).toBe(false); store.connection('saved'); expect(store.state.refreshFailed).toBe(false);
  await store.reconnect(); expect(store.state.refreshFailed).toBe(false);
});
it.each([false, true])('defers only the latest activation through canonical refresh and ignores deleted targets (deleted: %s)', async deleted => {
  const a = board(); const b = { ...board(), name: 'B' }; const c = { ...board(), name: 'C' };
  let documents = [a, b, c]; let revision = 1; let release!: () => void; let gate: Promise<void> | undefined;
  const reads: string[] = [];
  const client = createStudioClient(async (url, init) => {
    let value: unknown;
    if (url === '/session') value = { taskId: 'task', csrf: 'csrf' };
    else if (String(url).endsWith('/manifest')) {
      if (gate) await gate;
      value = { schemaVersion: 1, taskId: 'task', taskRevision: revision, name: 'Task', variants: [{ id: 'variant', number: 1, name: 'Variant', artboards: documents.map(document => ({ id: document.id, name: document.name, object: document.id })) }] };
    } else {
      const id = JSON.parse(String(init?.body)).input.artboardId as string; reads.push(id);
      value = { ok: true, data: { artboard: documents.find(document => document.id === id) } };
    }
    return new Response(JSON.stringify(value));
  });
  const store = new StudioStore(client); await store.load(); reads.length = 0;
  gate = new Promise<void>(resolve => { release = resolve; }); revision = 2;
  if (deleted) documents = [a, b];
  store.receive({ revision, changedArtboards: deleted ? [c.id] : [] });
  const first = store.activate(b.id); const latest = store.activate(c.id);
  expect(store.state.active!.id).toBe(a.id); expect(() => store.begin()).toThrow('CONTEXT_REFRESHING');
  release(); await Promise.all([first, latest]);
  await vi.waitFor(() => expect(store.state.pending).toBe(false));
  expect(store.state.active!.id).toBe(deleted ? a.id : c.id);
  expect(reads).not.toContain(b.id);
  if (deleted) expect(reads).not.toContain(c.id);
});
