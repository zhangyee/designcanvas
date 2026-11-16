import { act, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as core from '../../core/src/index.js';
import { StudioStore } from '../src/state/studio-store.js';
import { createStudioClient } from '../src/api/client.js';
import { InlineLabel, VariantName, TaskName } from '../src/canvas/InlineLabel.js';
import { VariantsPanel } from '../src/panels/VariantsPanel.js';
import { StatusBar } from '../src/panels/StatusBar.js';
import { sectionLayouts } from '../src/canvas/sections.js';
import { board } from './editing-fixture.js';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
async function fixture(options: { readOnly?: boolean; missingTarget?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dc-variant-rename-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const project = await core.initializeProject(root, { runtimeRoot: join(root, 'runtime') });
  const task = await core.createTask(project, { name: 'Task' }); const variantId = crypto.randomUUID(); const artboard = board();
  await core.applyTransaction(project, { schemaVersion: 1, taskId: task.taskId, baseTaskRevision: 0, operations: [{ type: 'variant.create', variantId, name: 'Original', artboards: [artboard] }] });
  let attempts = 0;
  const client = createStudioClient(async (url, init) => {
    try {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      let value: unknown;
      if (url === '/session') value = { taskId: task.taskId, csrf: 'csrf' };
      else if (String(url).endsWith('/manifest')) value = { ...await core.readTaskView(project, task.taskId), ...(options.readOnly ? { readOnly: true } : {}) };
      else if (body.command === 'transaction apply') { attempts++; value = { ok: true, data: await core.applyTransaction(project, body.input) }; }
      else {
        const manifest = await core.readTask(project, task.taskId);
        const ref = manifest.variants.flatMap(variant => variant.artboards).find(board => board.id === body.input.artboardId)!;
        value = { ok: true, data: { artboard: JSON.parse(Buffer.from(await core.getObject(core.openTask(project, task.taskId), ref.object)).toString()) } };
      }
      return new Response(JSON.stringify(value));
    } catch (error) {
      const detail = error as core.DesignCanvasError;
      return new Response(JSON.stringify({ error: { code: detail.code, message: detail.message } }), { status: 409 });
    }
  });
  const store = new StudioStore(client); await store.load();
  const container = document.createElement('div'); document.body.append(container); const reactRoot = createRoot(container);
  function Labels() {
    const state = useSyncExternalStore(store.subscribe, store.snapshot);
    return <><VariantName name={state.manifest!.variants[0]!.name} variantId={options.missingTarget ? crypto.randomUUID() : variantId} store={store} pending={state.pending || !!state.manifest?.readOnly} /><TaskName name={state.manifest!.name} store={store} pending={state.pending} /><VariantsPanel store={store} state={state} /><StatusBar state={state} /></>;
  }
  await act(async () => reactRoot.render(<Labels />));
  cleanups.push(async () => { act(() => reactRoot.unmount()); container.remove(); });
  const label = container.querySelector<HTMLElement>('[aria-label="Variant name"]')!;
  const type = async (name: string) => { await act(async () => { label.focus(); label.textContent = name; label.dispatchEvent(new InputEvent('input', { bubbles: true })); }); };
  const key = async (key: string, isComposing = false) => { const wasPending = store.state.pending; await act(async () => { label.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing, bubbles: true, cancelable: true })); if (!wasPending) await vi.waitFor(() => expect(store.state.pending).toBe(false)); }); };
  const external = async (name: string, receive = true) => {
    const manifest = await core.readTask(project, task.taskId);
    const event = await core.applyTransaction(project, { schemaVersion: 1, taskId: task.taskId, baseTaskRevision: manifest.taskRevision, operations: [{ type: 'variant.rename', variantId, name }] });
    if (receive) await act(async () => { store.receive(event); await vi.waitFor(() => expect(store.state.pending).toBe(false)); });
  };
  return { project, taskId: task.taskId, variantId, artboard, store, container, label, type, key, external, attempts: () => attempts };
}
it('commits a trimmed Unicode variant name with Enter, refreshes derived names and preserves boards', async () => {
  const f = await fixture(); const before = await core.readTask(f.project, f.taskId); const active = f.store.state.active;
  await f.type('  中文 · English  '); await f.key('Enter');
  const after = await core.readTask(f.project, f.taskId);
  expect(after.variants[0]!.name).toBe('中文 · English'); expect(after.taskRevision).toBe(2);
  expect(after.variants[0]!.artboards).toEqual(before.variants[0]!.artboards); expect(f.store.state.active).toBe(active);
  expect(f.store.state.projectionVersions).toEqual({}); expect(f.attempts()).toBe(1);
  expect(f.container.querySelector('[aria-label="Variants"]')!.textContent).toContain('中文 · English');
  expect(sectionLayouts(f.store.state.manifest, f.store.state.artboards)[0]!.subtitle).toBe('中文 · English');
  await act(async () => f.store.load()); expect(f.label.textContent).toBe('中文 · English');
});
it('Escape discards the variant draft without a canonical write', async () => {
  const f = await fixture(); await f.type('Cancelled'); await f.key('Escape');
  expect(f.label.textContent).toBe('Original'); expect(f.attempts()).toBe(0);
});
it.each(['', ' \t \n '])('shows visible validation for a blank variant name (%j)', async value => {
  const f = await fixture(); await f.type(value); await f.key('Enter');
  expect(f.container.querySelector('[role="alert"]')?.textContent ?? '').toMatch(/must not be empty/i);
  expect(f.label.textContent).toBe('Original'); expect(f.attempts()).toBe(0);
});
it('does not save or cancel while the IME consumes Enter or Escape', async () => {
  const f = await fixture(); await f.type('中文 · English');
  await act(async () => f.label.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
  await f.key('Enter', true); await f.key('Escape', true);
  expect(document.activeElement).toBe(f.label); expect(f.label.textContent).toBe('中文 · English'); expect(f.attempts()).toBe(0);
  await act(async () => f.label.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
  await f.key('Enter'); expect(f.store.state.manifest!.variants[0]!.name).toBe('中文 · English');
});
it('refuses a stale draft after a completed external refresh without posting it at the new revision', async () => {
  const f = await fixture(); await f.type('Old draft'); await f.external('External canonical');
  await f.key('Enter');
  expect(f.attempts()).toBe(0); expect(f.label.textContent).toBe('External canonical');
  expect(f.container.querySelector('[role="alert"]')?.textContent ?? '').toMatch(/canonical design changed/i);
  expect((await core.readTask(f.project, f.taskId)).taskRevision).toBe(2);
});
it('recovers the current canonical name and shows the core conflict when SSE has not arrived', async () => {
  const f = await fixture(); await f.type('Old draft'); await f.external('External canonical', false); await f.key('Enter');
  expect(f.label.textContent).toBe('External canonical'); expect(f.attempts()).toBe(1);
  expect(f.container.querySelector('[role="alert"]')?.textContent ?? '').toMatch(/changed context/i);
  expect(f.store.state.canUndo).toBe(false); expect((await core.readTask(f.project, f.taskId)).taskRevision).toBe(2);
});
it('undoes and redoes a rename while retaining earlier task-title history and board identity', async () => {
  const f = await fixture(); const boards = f.store.state.manifest!.variants[0]!.artboards;
  await act(async () => { await f.store.execute([{ type: 'task.rename', name: 'Earlier task edit' }]); });
  await f.type('Renamed'); await f.key('Enter');
  await act(async () => f.store.undo()); expect(f.label.textContent).toBe('Original'); expect(f.store.state.canUndo).toBe(true);
  await act(async () => f.store.redo()); expect(f.label.textContent).toBe('Renamed');
  await act(async () => { await f.store.undo(); await f.store.undo(); });
  expect(f.store.state.manifest!.name).toBe('Task'); expect(f.store.state.manifest!.variants[0]!.artboards).toEqual(boards);
});
it('does not submit a draft while a canonical refresh is pending', async () => {
  const f = await fixture(); await f.type('Unsaved');
  await act(async () => { f.store.begin(); }); expect(f.label.getAttribute('contenteditable')).toBe('false');
  await f.key('Enter'); expect(f.attempts()).toBe(0); expect(f.label.textContent).toBe('Original');
  await act(async () => f.store.cancel());
});

it('keeps read-only variant labels non-editable and refuses synthetic blur writes', async () => {
  const f = await fixture({ readOnly: true }); expect(f.label.getAttribute('contenteditable')).toBe('false');
  await f.type('Forbidden'); await f.key('Enter'); expect(f.attempts()).toBe(0);
  expect((await core.readTask(f.project, f.taskId)).variants[0]!.name).toBe('Original');
});
it('displays real server validation errors and restores the canonical variant label', async () => {
  const f = await fixture({ missingTarget: true }); await f.type('Missing target'); await f.key('Enter');
  expect(f.container.querySelector('[role="alert"]')?.textContent).toContain('Variant does not exist');
  expect(f.label.textContent).toBe('Original'); expect((await core.readTask(f.project, f.taskId)).taskRevision).toBe(1);
});
it('retains the task-title stale-edit guard when the shared label preserves focused drafts', async () => {
  const f = await fixture(); const title = f.container.querySelector<HTMLElement>('[aria-label="Task title"]')!;
  await act(async () => { title.focus(); title.textContent = 'Old task draft'; });
  await f.external('External variant');
  await act(async () => { title.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await vi.waitFor(() => expect(f.store.state.pending).toBe(false)); });
  expect((await core.readTask(f.project, f.taskId)).name).toBe('Task'); expect(f.attempts()).toBe(0);
});

it('keeps unguarded artboard labels restoring canonical text during pending refreshes', async () => {
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
  cleanups.push(async () => { act(() => root.unmount()); container.remove(); });
  const render = (name: string, pending: boolean) => root.render(<InlineLabel name={name} label="Artboard title" pending={pending} currentName={() => name} onCommit={async () => {}} />);
  act(() => render('Original board', false)); const label = container.querySelector<HTMLElement>('[role="textbox"]')!;
  act(() => { label.focus(); label.textContent = 'Old draft'; render('Current board', true); });
  expect(label.textContent).toBe('Current board');
});
it.each(['composition state', 'native flag', 'legacy keycode'] as const)('isolates IME Escape from outer shortcuts without preventing native composition (%s)', async mode => {
  const f = await fixture(); await f.type('输入中 · Draft'); let outerEscapes = 0;
  const shortcut = (event: KeyboardEvent) => { if (event.key === 'Escape') outerEscapes++; };
  window.addEventListener('keydown', shortcut);
  try {
    if (mode === 'composition state') await act(async () => f.label.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })));
    const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, isComposing: mode === 'native flag', keyCode: mode === 'legacy keycode' ? 229 : 27 });
    await act(async () => { f.label.dispatchEvent(event); });
    expect(outerEscapes).toBe(0); expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(f.label); expect(f.label.textContent).toBe('输入中 · Draft'); expect(f.attempts()).toBe(0);
    if (mode === 'composition state') await act(async () => f.label.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })));
    await f.key('Escape'); expect(f.label.textContent).toBe('Original'); expect(f.attempts()).toBe(0);
  } finally { window.removeEventListener('keydown', shortcut); }
});
