import { expect, it, vi } from 'vitest';
import { StudioStore } from '../src/state/studio-store.js';
import { createStudioClient } from '../src/api/client.js';
import { board } from './editing-fixture.js';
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
