import { it, expect } from 'vitest';
import { createStudioClient } from '../src/api/client.js';
import { StudioStore } from '../src/state/studio-store.js';
import { beginTextDraft } from '../src/editor/text-draft.js';
import { board, ids } from './editing-fixture.js';

it('publishes local text dirtiness independently of pending and clears it on cancel and noop', async () => {
  const document = board();
  const client = createStudioClient(async url => new Response(JSON.stringify(url === '/session' ? { taskId: 'task', csrf: 'csrf' } : String(url).endsWith('/manifest') ? { taskId: 'task', taskRevision: 1, variants: [{ id: 'variant', artboards: [{ id: document.id }] }] } : { ok: true, data: { artboard: document } })));
  const store = new StudioStore(client); await store.load(); const changes: boolean[] = []; store.subscribe(() => { changes.push(store.state.textDraftDirty); });
  const draft = beginTextDraft(store, store.state.active!, [ids[0]!]); draft.preview('Local');
  expect(store.state.textDraftDirty).toBe(true); expect(store.state.pending).toBe(false); expect(store.state.active!.projectData).toEqual(document.projectData);
  draft.preview('Layer 1'); expect(store.state.textDraftDirty).toBe(false); await draft.commit(); expect(store.state.canUndo).toBe(false);
  const cancelled = beginTextDraft(store, store.state.active!, [ids[0]!]); cancelled.preview('Cancelled'); cancelled.cancel();
  expect(store.state.textDraftDirty).toBe(false); expect(changes).toEqual([true, false, true, false]);
});

it('accepts a legacy plain text leaf but rejects markup containers and preserves decoded content', async () => {
  const { canEditText, leafText } = await import('../src/editor/text-draft.js');
  const { layers } = await import('../src/editor/commands.js');
  const document = board(); const component = layers(document)[0]!.component; delete component.components; component.content = 'Fish &amp; Chips';
  expect(canEditText(document, [ids[0]!])).toBe(true); expect(leafText(component)).toBe('Fish & Chips');
  component.content = '<span>Nested</span>'; expect(canEditText(document, [ids[0]!])).toBe(false);
});

it('controller teardown restores attributes and removes blur/keyboard ownership; read-only never enters', async () => {
  const { attachInlineText } = await import('../src/editor/inline-text.js');
  const canonical = board();
  const client = createStudioClient(async url => new Response(JSON.stringify(url === '/session' ? { taskId: 'task', csrf: 'csrf' } : String(url).endsWith('/manifest') ? { taskId: 'task', taskRevision: 1, variants: [{ id: 'variant', artboards: [{ id: canonical.id }] }] } : { ok: true, data: { artboard: canonical } })));
  const store = new StudioStore(client); await store.load();
  const body = document.createElement('div'); document.body.append(body); const leaf = document.createElement('div'); leaf.dataset.dcId = ids[0]!; leaf.textContent = 'Layer 1'; body.append(leaf);
  const controller = attachInlineText(body, store.state.active!, store);
  leaf.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); expect(leaf.getAttribute('contenteditable')).toBe('plaintext-only');
  leaf.textContent = 'Draft'; leaf.dispatchEvent(new Event('input')); expect(store.state.textDraftDirty).toBe(true);
  controller.destroy(); expect(leaf.getAttribute('contenteditable')).toBeNull(); expect(leaf.textContent).toBe('Layer 1'); expect(store.state.textDraftDirty).toBe(false);
  const key = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }); leaf.dispatchEvent(key); leaf.dispatchEvent(new Event('blur')); expect(key.defaultPrevented).toBe(false); expect(store.state.pending).toBe(false);
  store.state.manifest!.readOnly = true; const readonly = attachInlineText(body, store.state.active!, store); leaf.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); expect(leaf.getAttribute('contenteditable')).toBeNull(); readonly.destroy(); body.remove();
});
