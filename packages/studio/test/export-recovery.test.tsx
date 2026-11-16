import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { ExportPanel } from '../src/panels/ExportPanel.js';
import { createStudioClient } from '../src/api/client.js';
import { StudioStore } from '../src/state/studio-store.js';
import { goldenArtboard } from './fixtures/golden-corpus.js';
async function panel(respond: (url: string, init?: RequestInit) => Promise<Response>) {
  const requests: { url: string; init?: RequestInit }[] = [];
  const client = createStudioClient(async (url, init) => { requests.push({ url: String(url), ...(init ? { init } : {}) }); if (url === '/session' && requests.length === 1) return Response.json({ taskId: 'task', csrf: 'secret' }); return respond(String(url), init); });
  await client.bootstrap(); const store = new StudioStore(client);
  store.state = { ...store.state, active: goldenArtboard, briefConfirmed: true, manifest: { schemaVersion: 1, taskId: 'task', name: 'Synthetic design', taskRevision: 1, briefObject: null, nextVariantNumber: 2, snapshots: [], updatedAt: '', variants: [{ id: 'variant', number: 1, name: 'First', artboards: [{ id: goldenArtboard.id, name: goldenArtboard.name, semanticSlot: goldenArtboard.semanticSlot, object: 'b'.repeat(64) }] }] } };
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
  const render = async () => { await act(async () => root.render(<ExportPanel store={store} state={store.state} />)); };
  await render();
  const button = (name: string) => [...container.querySelectorAll('button')].find(b => b.textContent === name)!;
  const click = async (name: string) => { await act(async () => button(name).click()); };
  const change = async (name: string, value: string) => { const select = container.querySelector<HTMLSelectElement>(`[aria-label="${name}"]`)!; await act(async () => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })); }); };
  return { store, container, requests, render, button, click, change, close: () => { act(() => root.unmount()); container.remove(); } };
}
it('selects and cancels folders without exporting, locks chooser pending, and explicitly exports chosen format/scale', async () => {
  let release!: (value: Response) => void; let picks = 0; const commands: unknown[] = [];
  const p = await panel(async (url, init) => {
    if (url.endsWith('/export-directory')) { picks++; if (picks === 1) return new Promise(resolve => { release = resolve; }); return Response.json({ directory: null }); }
    commands.push(JSON.parse(String(init?.body))); return Response.json({ ok: true, data: { taskRevision: 1, results: [{ artboardId: goldenArtboard.id, ok: true, destination: '/tmp/设计/result.png' }] } });
  });
  try {
    expect(p.button('Export PNG').disabled).toBe(true); expect(p.container.querySelector('input[aria-label="Export destination"]')).toBeNull();
    await p.click('Choose folder'); expect(p.button('Choosing folder…').disabled).toBe(true); expect(commands).toEqual([]);
    await act(async () => release(Response.json({ directory: '/tmp/设计' })));
    expect(p.container.querySelector('[aria-label="Export destination"]')!.textContent).toContain('/tmp/设计'); expect(commands).toEqual([]);
    await p.click('Choose folder'); expect(p.container.textContent).toContain('/tmp/设计');
    await p.change('PNG scale', '3'); await p.click('Export PNG');
    expect(commands).toEqual([{ command: 'export png', input: { schemaVersion: 1, taskId: 'task', outputDirectory: '/tmp/设计', scale: 3, artboardIds: [goldenArtboard.id] } }]);
    expect(p.container.textContent).toContain('1 of 1 artboards exported');
    await p.change('Export format', 'pdf'); expect(p.button('Export PDF').disabled).toBe(false);
  } finally { p.close(); }
});
it('retains selection, destination and known report after transport loss and probes read-only without replay over a draft', async () => {
  let exports = 0;
  const p = await panel(async (url) => {
    if (url.endsWith('/export-directory')) return Response.json({ directory: '/tmp/retained' });
    if (url === '/session') return Response.json({ taskId: 'task', csrf: 'secret' });
    exports++; if (exports === 1) return Response.json({ error: { code: 'PARTIAL_FAILURE', message: 'Partial', details: { results: [{ artboardId: goldenArtboard.id, ok: true, destination: '/tmp/retained/result.pdf' }] } } }, { status: 400 });
    throw new TypeError('private network body');
  });
  try {
    await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.change('Export scope', 'selected');
    const checkbox = p.container.querySelector<HTMLInputElement>('input[type=checkbox]')!; await act(async () => checkbox.click());
    await p.click('Export PDF'); expect(p.container.textContent).toContain('1 of 1 artboards exported');
    await p.click('Export PDF'); expect(p.container.textContent).toContain('outcome is unknown'); expect(p.container.textContent).toContain('Inspect the selected folder');
    expect(p.container.textContent).toContain('1 of 1 artboards exported'); expect(p.container.textContent).toContain('/tmp/retained'); expect(checkbox.checked).toBe(true); expect(exports).toBe(2);
    p.store.state = { ...p.store.state, status: 'offline', textDraftDirty: true }; await p.render(); await p.click('Check connection');
    expect(p.requests.at(-1)!.url).toBe('/session'); expect(p.container.textContent).toContain('draft'); expect(p.button('Reconnect saved design')).toBeUndefined(); expect(exports).toBe(2); expect(p.store.state.textDraftDirty).toBe(true);
    expect(p.container.textContent).not.toContain('private network body');
  } finally { p.close(); }
});
it('distinguishes offline, conflict, draft and actual saving and never exports while blocked', async () => {
  const p = await panel(async () => Response.json({ directory: '/tmp/out' }));
  try {
    await p.click('Choose folder');
    for (const [change, message] of [[{ status: 'offline' }, 'local DesignCanvas service'], [{ status: 'conflict' }, 'conflict'], [{ status: 'saved', textDraftDirty: true }, 'draft'], [{ status: 'saving', textDraftDirty: false, pending: true }, 'current edit to save']] as const) {
      p.store.state = { ...p.store.state, ...change }; await p.render(); expect(p.container.textContent).toContain(message); expect(p.button('Export PNG').disabled).toBe(true);
      if (change.status === 'offline' || change.status === 'conflict') expect(p.container.textContent).not.toContain('current edit to save');
    }
    expect(p.requests.filter(r => r.url === '/commands')).toEqual([]);
  } finally { p.close(); }
});
it('locks duplicate export while pending and distinguishes choosing from exporting', async () => {
  let finish!: (response: Response) => void;
  const p = await panel(async url => url.endsWith('/export-directory') ? Response.json({ directory: '/tmp/out' }) : new Promise(resolve => { finish = resolve; }));
  try {
    await p.click('Choose folder'); await p.click('Export PNG'); expect(p.button('Exporting PNG…').disabled).toBe(true);
    await p.click('Exporting PNG…'); expect(p.requests.filter(r => r.url === '/commands')).toHaveLength(1);
    await act(async () => finish(Response.json({ ok: true, data: { results: [] } }))); expect(p.button('Export PNG').disabled).toBe(false);
  } finally { p.close(); }
});
it('keeps a successful probe read-only when a draft starts while the request is in flight', async () => {
  let release!: (response: Response) => void;
  const p = await panel(async url => { if (url === '/session') return new Promise(resolve => { release = resolve; }); throw Error('Canonical refresh must not happen'); });
  try {
    p.store.state = { ...p.store.state, status: 'offline' }; await p.render(); await p.click('Check connection');
    p.store.setTextDraftDirty(true);
    await act(async () => release(Response.json({ taskId: 'task', csrf: 'secret' })));
    expect(p.requests.map(r => r.url)).toEqual(['/session', '/session']);
    expect(p.container.textContent).toContain('draft'); expect(p.store.state.textDraftDirty).toBe(true); expect(p.store.state.status).toBe('offline');
  } finally { p.close(); }
});
for (const status of [200, 400]) it(`retains the known report and inputs with unknown export outcome when the ${status} response stream disconnects`, async () => {
  let exports = 0;
  const p = await panel(async url => {
    if (url.endsWith('/export-directory')) return Response.json({ directory: '/tmp/retained-stream' });
    exports++;
    if (exports === 1) return Response.json({ ok: true, data: { results: [{ artboardId: goldenArtboard.id, ok: true, destination: '/tmp/retained-stream/result.pdf' }] } });
    let chunks = 0;
    return new Response(new ReadableStream<Uint8Array>({ pull(controller) { if (chunks++ === 0) controller.enqueue(new TextEncoder().encode('{"ok":')); else controller.error(new TypeError('private response stream diagnostic')); } }), { status });
  });
  try {
    await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.change('Export scope', 'selected');
    const checkbox = p.container.querySelector<HTMLInputElement>('input[type=checkbox]')!; await act(async () => checkbox.click());
    await p.click('Export PDF'); expect(p.container.textContent).toContain('1 of 1 artboards exported');
    await p.click('Export PDF');
    expect(p.container.textContent).toContain('outcome is unknown'); expect(p.container.textContent).toContain('files may have been written'); expect(p.container.textContent).toContain('Inspect the selected folder');
    expect(p.container.textContent).toContain('1 of 1 artboards exported'); expect(p.container.querySelector('[aria-label="Export destination"]')!.textContent).toBe('/tmp/retained-stream');
    expect(p.container.querySelector<HTMLSelectElement>('[aria-label="Export format"]')!.value).toBe('pdf'); expect(p.container.querySelector<HTMLSelectElement>('[aria-label="Export scope"]')!.value).toBe('selected'); expect(checkbox.checked).toBe(true);
    expect(p.container.textContent).not.toContain('private response stream diagnostic'); expect(p.container.textContent).not.toContain('EXPORT_FAILED'); expect(p.button('Export PDF').disabled).toBe(true); expect(p.button('Check connection')).toBeDefined();
    await p.click('Export PDF'); expect(exports).toBe(2); expect(p.requests.filter(request => request.url === '/commands')).toHaveLength(2);
  } finally { p.close(); }
});
