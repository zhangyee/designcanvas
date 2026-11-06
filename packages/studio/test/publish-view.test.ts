import { expect, it, vi } from 'vitest';
import { publishView, stopPublishingView, StudioStore } from '../src/state/studio-store.js';
import { createStudioClient } from '../src/api/client.js';
import { board } from './editing-fixture.js';
it('publishes observed selection, explicit visibility and transient draft dirtiness', async () => {
  const sent: unknown[] = []; const client = createStudioClient(async (url, init) => { if (url === '/session') return new Response(JSON.stringify({ taskId: 'task', csrf: 'c' })); sent.push(JSON.parse(String(init?.body))); return new Response(JSON.stringify({ ok: true, data: { ok: true } })); }); await client.bootstrap();
  const store = new StudioStore(client); const active = board(); store.state = { ...store.state, active, manifest: { taskId: 'task' } as never, selected: [active.nodes[0]!.id], textDraftDirty: true };
  await publishView(store, { visibleArtboardIds: [active.id] });
  expect(sent).toEqual([{ command: 'view set', input: { schemaVersion: 1, taskId: 'task', activeArtboardId: active.id, selectedNodeIds: [active.nodes[0]!.id], selectedCanvasItemIds: [], visibleArtboardIds: [active.id], dirty: true } }]);
});
it('serializes publications so a slow old view cannot overwrite the latest selection', async () => {
  let release!: () => void; let entered!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); const first = new Promise<void>(resolve => { entered = resolve; });
  const started: string[][] = []; let persisted: string[] = [];
  const client = createStudioClient(async (url, init) => { if (url === '/session') return new Response(JSON.stringify({ taskId: 'task', csrf: 'c' })); const value = JSON.parse(String(init?.body)).input.selectedNodeIds as string[]; started.push(value); if (started.length === 1) { entered(); await gate; } persisted = value; return new Response(JSON.stringify({ ok: true, data: { ok: true } })); }); await client.bootstrap();
  const store = new StudioStore(client); const active = board(); store.state = { ...store.state, active, manifest: { taskId: 'task' } as never, selected: [active.nodes[0]!.id] };
  const old = publishView(store, { visibleArtboardIds: [] }); await first;
  store.select([active.nodes[1]!.id]); const latest = publishView(store, { visibleArtboardIds: [] }); await Promise.resolve();
  try { expect(started).toHaveLength(1); } finally { release(); await Promise.all([old, latest]); }
  expect(persisted).toEqual([active.nodes[1]!.id]);
});
it('retries a transient failed publication without another gesture', async () => {
  vi.useFakeTimers(); let attempts = 0; let persisted: unknown;
  const client = createStudioClient(async (url, init) => { if (url === '/session') return new Response(JSON.stringify({ taskId: 'task', csrf: 'c' })); attempts++; if (attempts === 1) return new Response(JSON.stringify({ error: { message: 'Temporary outage' } }), { status: 503 }); persisted = JSON.parse(String(init?.body)).input; return new Response(JSON.stringify({ ok: true, data: { ok: true } })); }); await client.bootstrap();
  const store = new StudioStore(client); store.state = { ...store.state, manifest: { taskId: 'task' } as never };
  const done = publishView(store, { visibleArtboardIds: [] }).catch(() => {});
  try { await vi.advanceTimersByTimeAsync(250); expect(attempts).toBe(2); expect(persisted).toMatchObject({ dirty: false, selectedNodeIds: [] }); await done; }
  finally { stopPublishingView(store); vi.useRealTimers(); }
});
it('coalesces newer pending state behind a failed request and stops retries on teardown', async () => {
  vi.useFakeTimers(); const requests: string[][] = []; let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const client = createStudioClient(async (url, init) => { if (url === '/session') return new Response(JSON.stringify({ taskId: 'task', csrf: 'c' })); requests.push(JSON.parse(String(init?.body)).input.selectedNodeIds); if (requests.length === 1) await gate; return new Response(JSON.stringify({ error: { message: 'Temporary outage' } }), { status: 503 }); }); await client.bootstrap();
  const store = new StudioStore(client); const active = board(); store.state = { ...store.state, active, manifest: { taskId: 'task' } as never, selected: [active.nodes[0]!.id] };
  const old = publishView(store, { visibleArtboardIds: [] }).catch(() => {}); await vi.advanceTimersByTimeAsync(0);
  store.select([active.nodes[1]!.id]); const middle = publishView(store, { visibleArtboardIds: [active.id] }).catch(() => {});
  store.select([]); const latest = publishView(store, { visibleArtboardIds: [] }).catch(() => {}); release();
  try { await vi.advanceTimersByTimeAsync(250); expect(requests).toEqual([[active.nodes[0]!.id], []]); stopPublishingView(store); await vi.advanceTimersByTimeAsync(20000); expect(requests).toHaveLength(2); await Promise.all([old, middle, latest]); }
  finally { stopPublishingView(store); vi.useRealTimers(); }
});
it('teardown while a request is in flight prevents its failure from scheduling more work', async () => {
  vi.useFakeTimers(); let attempts = 0; let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  const client = createStudioClient(async url => { if (url === '/session') return new Response(JSON.stringify({ taskId: 'task', csrf: 'c' })); attempts++; await gate; return new Response(JSON.stringify({ error: { message: 'Temporary outage' } }), { status: 503 }); }); await client.bootstrap();
  const store = new StudioStore(client); store.state = { ...store.state, manifest: { taskId: 'task' } as never };
  const done = publishView(store, { visibleArtboardIds: [] }); await vi.advanceTimersByTimeAsync(0); stopPublishingView(store); release();
  try { await done; await vi.advanceTimersByTimeAsync(20000); expect(attempts).toBe(1); }
  finally { stopPublishingView(store); vi.useRealTimers(); }
});
