import { expect, it } from 'vitest';
import { publishView, StudioStore } from '../src/state/studio-store.js';
import { createStudioClient } from '../src/api/client.js';
import { board } from './editing-fixture.js';
it('publishes observed selection, explicit visibility and transient draft dirtiness', async () => {
  const sent: unknown[] = []; const client = createStudioClient(async (url, init) => { if (url === '/session') return new Response(JSON.stringify({ taskId: 'task', csrf: 'c' })); sent.push(JSON.parse(String(init?.body))); return new Response(JSON.stringify({ ok: true, data: { ok: true } })); }); await client.bootstrap();
  const store = new StudioStore(client); const active = board(); store.state = { ...store.state, active, manifest: { taskId: 'task' } as never, selected: [active.nodes[0]!.id], textDraftDirty: true };
  await publishView(store, { visibleArtboardIds: [active.id] });
  expect(sent).toEqual([{ command: 'view set', input: { schemaVersion: 1, taskId: 'task', activeArtboardId: active.id, selectedNodeIds: [active.nodes[0]!.id], visibleArtboardIds: [active.id], dirty: true } }]);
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
