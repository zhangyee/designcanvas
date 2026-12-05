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
  let presentation = { theme: 'dark' as 'dark' | 'light' | 'warm', zoom: .482260711 };
  const render = async (next = presentation) => { presentation = next; await act(async () => root.render(<ExportPanel store={store} state={store.state} canvasPresentation={presentation} />)); };
  await render();
  const button = (name: string) => [...container.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') ?? b.textContent) === name)!;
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
    expect(p.button('Export PNG').disabled).toBe(true); expect(p.container.querySelector('.export-destination input')).toBeNull();
    await p.click('Choose folder'); expect(p.button('Choosing folder…').disabled).toBe(true); expect(commands).toEqual([]);
    await act(async () => release(Response.json({ directory: '/tmp/设计' })));
    expect(p.button('Change folder, 设计').title).toBe('/tmp/设计'); expect(commands).toEqual([]);
    await p.click('Change folder, 设计'); expect(p.button('Change folder, 设计').title).toBe('/tmp/设计');
    await p.change('PNG scale', '3'); await p.click('Export PNG');
    expect(commands).toEqual([{ command: 'export png', input: { schemaVersion: 1, taskId: 'task', outputDirectory: '/tmp/设计', scale: 3, artboardIds: [goldenArtboard.id], exportName: 'Synthetic design - Payment & review', includeManifest: false, overwrite: false } }]);
    expect(p.container.textContent).toContain('1 image saved');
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
    await p.click('Export PDF'); expect(p.container.textContent).toContain('PDF saved · 1 page');
    await p.click('Export PDF'); expect(p.container.textContent).toContain('Connection lost.'); expect(p.container.textContent).toContain('Check the selected folder before retrying.');
    expect(p.container.textContent).toContain('Previous export: PDF · 1 page saved'); expect(p.container.textContent).toContain('retained'); expect(checkbox.checked).toBe(true); expect(exports).toBe(2);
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
    await p.click('Export PDF'); expect(p.container.textContent).toContain('PDF saved · 1 page');
    await p.click('Export PDF');
    expect(p.container.textContent).toContain('Connection lost.'); expect(p.container.textContent).toContain('Check the selected folder before retrying.');
    expect(p.container.textContent).toContain('Previous export: PDF · 1 page saved'); expect(p.button('Change folder, retained-stream').title).toBe('/tmp/retained-stream');
    expect(p.container.querySelector<HTMLSelectElement>('[aria-label="Export format"]')!.value).toBe('pdf'); expect(p.container.querySelector<HTMLSelectElement>('[aria-label="Export scope"]')!.value).toBe('selected'); expect(checkbox.checked).toBe(true);
    expect(p.container.textContent).not.toContain('private response stream diagnostic'); expect(p.container.textContent).not.toContain('EXPORT_FAILED'); expect(p.button('Export PDF').disabled).toBe(true); expect(p.button('Check connection')).toBeDefined();
    await p.click('Export PDF'); expect(exports).toBe(2); expect(p.requests.filter(request => request.url === '/commands')).toHaveLength(2);
  } finally { p.close(); }
});

it('labels the previous Current-artboard PDF separately from a pending then unknown All-five attempt', async () => {
  let exports = 0; let disconnect!: (reason: unknown) => void;
  const p = await panel(async url => {
    if (url.endsWith('/export-directory')) return Response.json({ directory: '/tmp/known-pdf' });
    exports++;
    if (exports === 1) return Response.json({ ok: true, data: { taskRevision: 42, results: [{ artboardId: goldenArtboard.id, ok: true, destination: '/tmp/known-pdf/export.pdf' }], manifest: '/tmp/known-pdf/manifest.json' } });
    return new Promise((_resolve, reject) => { disconnect = reject; });
  });
  try {
    const first = p.store.state.manifest!.variants[0]!.artboards[0]!;
    p.store.state = { ...p.store.state, manifest: { ...p.store.state.manifest!, taskRevision: 41, variants: [{ ...p.store.state.manifest!.variants[0]!, artboards: [first, ...Array.from({ length: 4 }, (_, index) => ({ ...first, id: `other-${index}`, name: `Other ${index}` }))] }] } }; await p.render();
    await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.click('Export PDF');
    expect(p.container.querySelector('[aria-label="Export progress"]')!.textContent).toBe('PDF saved · 1 page');
    await p.change('Export scope', 'all');
    p.store.state = { ...p.store.state, manifest: { ...p.store.state.manifest!, taskRevision: 43 } }; await p.render(); await p.click('Export PDF');
    expect(p.container.querySelector('[aria-label="Previous export"]')!.textContent).toBe('Previous export: PDF · 1 page saved');
    expect(p.container.querySelector('[aria-label="Export progress"]')!.textContent).toBe('Exporting 5 artboards…');
    p.store.state = { ...p.store.state, manifest: { ...p.store.state.manifest!, taskRevision: 44 } }; await p.render();
    await act(async () => disconnect(new TypeError('synthetic disconnect')));
    expect(p.container.querySelector('[aria-label="Export progress"]')!.textContent).toBe('Connection lost. Check the selected folder before retrying.');
    expect(p.container.querySelectorAll('[aria-label="Previous export"]')).toHaveLength(1);
    expect(p.container.textContent).not.toMatch(/revision|manifest.json|\/tmp\//);
    const commands = p.requests.filter(item => item.url === '/commands').map(item => JSON.parse(String(item.init!.body)));
    expect(commands.map(item => item.input.artboardIds)).toEqual([[goldenArtboard.id], p.store.state.manifest!.variants[0]!.artboards.map(board => board.id)]);
    await p.change('Export format', 'png'); await p.change('Export scope', 'selected');
    expect(p.container.textContent).toContain('Previous export: PDF · 1 page saved'); expect(exports).toBe(2);
  } finally { p.close(); }
});

it('retains one previous artifact report when a later All-five export returns a definitive structured failure', async () => {
  let exports = 0; let folder = '/tmp/completed-A'; let requested: string[] = [];
  const p = await panel(async (url, init) => {
    if (url.endsWith('/export-directory')) return Response.json({ directory: folder });
    exports++; requested = JSON.parse(String(init!.body)).input.artboardIds;
    if (exports === 1) return Response.json({ ok: true, data: { taskRevision: 41, results: [{ artboardId: goldenArtboard.id, ok: true, destination: '/tmp/completed-A/export.pdf' }], manifest: '/tmp/completed-A/manifest.json' } });
    return Response.json({ error: { code: 'PARTIAL_FAILURE', message: 'No outputs published', details: { taskRevision: 42, results: requested.map(artboardId => ({ artboardId, ok: false, destination: '/tmp/failed-B/export.pdf', error: { code: 'DESTINATION_EXISTS', message: 'Existing file retained' } })), manifest: '/tmp/failed-B/manifest.json' } } }, { status: 400 });
  });
  try {
    const first = p.store.state.manifest!.variants[0]!.artboards[0]!;
    p.store.state = { ...p.store.state, manifest: { ...p.store.state.manifest!, taskRevision: 41, variants: [{ ...p.store.state.manifest!.variants[0]!, artboards: [first, ...Array.from({ length: 4 }, (_, index) => ({ ...first, id: `failed-${index}`, name: `Failed ${index}` }))] }] } }; await p.render();
    await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.click('Export PDF');
    folder = '/tmp/failed-B'; await p.click('Change folder, completed-A'); await p.change('Export scope', 'all');
    p.store.state = { ...p.store.state, manifest: { ...p.store.state.manifest!, taskRevision: 42 } }; await p.render(); await p.click('Export PDF');
    expect(p.container.querySelector('[aria-label="Previous export"]')!.textContent).toBe('Previous export: PDF · 1 page saved');
    expect(p.container.querySelector('[aria-label="Export progress"]')!.textContent).toBe('0 of 5 artboards exported');
    expect(p.container.textContent).toContain('export.pdf already exists.'); expect(p.container.querySelectorAll('li')).toHaveLength(0);
    expect(p.container.textContent).not.toMatch(/revision|manifest.json|\/tmp\//);
    expect(requested).toHaveLength(5); expect(exports).toBe(2);
    expect(p.button('Change folder, failed-B').title).toBe('/tmp/failed-B'); expect(p.button('Export PDF').disabled).toBe(false);
    await p.click('Export PDF');
    expect(exports).toBe(3); expect(p.container.querySelectorAll('[aria-label="Previous export"]')).toHaveLength(1);
    expect(p.container.textContent).toContain('Previous export: PDF · 1 page saved');
  } finally { p.close(); }
});

it('groups duplicate PDF rows into one explicit choice and binds Replace to the captured no-clobber request', async () => {
  const commands: { command: string; input: Record<string, unknown> }[] = [];
  const p = await panel(async (url, init) => {
    if (url.endsWith('/export-directory')) return Response.json({ directory: '/tmp/collision-owned' });
    const body = JSON.parse(String(init!.body)); commands.push(body);
    return Response.json({ ok: true, data: body.input.overwrite ? { conflicts: ['export.pdf'], results: [{ artboardId: goldenArtboard.id, ok: true, destination: '/tmp/collision-owned/export.pdf' }] } : { conflicts: ['export.pdf', 'manifest.json'], manifestError: { code: 'MANIFEST_WRITE_FAILED', message: 'private manifest diagnostic' }, results: [{ artboardId: goldenArtboard.id, ok: false, destination: '/tmp/collision-owned/export.pdf', error: { code: 'DESTINATION_EXISTS', message: 'private diagnostic' } }] } });
  });
  try {
    await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.click('Export PDF');
    expect(commands[0]!.input.overwrite).toBe(false);
    expect(p.container.textContent!.match(/export.pdf already exists\./g)).toHaveLength(1);
    expect(p.container.textContent).not.toMatch(/DESTINATION_EXISTS|private diagnostic|revision|manifest.json|\/tmp\//);
    await p.click('Replace'); expect(commands[1]!.input).toEqual({ ...commands[0]!.input, overwrite: true });
    expect(p.container.textContent).toContain('PDF saved · 1 page'); expect(p.button('Replace')).toBeUndefined();
  } finally { p.close(); }
});

it('opens a contextual Save as editor, cancels without writing, and normalizes a Unicode PDF stem without overwrite', async () => {
  const commands: { input: Record<string, unknown> }[] = [];
  const p = await panel(async (url, init) => {
    if (url.endsWith('/export-directory')) return Response.json({ directory: '/tmp/collision-owned' });
    const body = JSON.parse(String(init!.body)); commands.push(body);
    return Response.json({ ok: true, data: commands.length > 1 ? { results: [{ artboardId: goldenArtboard.id, ok: true, destination: '/tmp/private-result.pdf' }] } : { conflicts: ['export.pdf'], results: [{ artboardId: goldenArtboard.id, ok: false, destination: '/tmp/export.pdf', error: { code: 'DESTINATION_EXISTS' } }] } });
  });
  try {
    await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.click('Export PDF'); await p.click('Save as…');
    let input = p.container.querySelector<HTMLInputElement>('input[aria-label="File name"]')!;
    expect(input.value).toBe('Synthetic design - Payment & review (2)'); await p.click('Cancel'); expect(commands).toHaveLength(1);
    await p.click('Save as…'); input = p.container.querySelector<HTMLInputElement>('input[aria-label="File name"]')!;
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))); expect(commands).toHaveLength(1); expect(p.button('Save as…')).toBeDefined();
    await p.click('Save as…'); input = p.container.querySelector<HTMLInputElement>('input[aria-label="File name"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '  设计.PDF  '); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await p.click('Save'); expect(commands[1]!.input).toMatchObject({ exportName: '设计', overwrite: false, outputDirectory: '/tmp/collision-owned' });
  } finally { p.close(); }
});

it('invalidates collision choices when the requested format changes', async () => {
  const p = await panel(async url => url.endsWith('/export-directory') ? Response.json({ directory: '/tmp/collision-owned' }) : Response.json({ ok: true, data: { conflicts: ['export.pdf'], results: [{ artboardId: goldenArtboard.id, ok: false, error: { code: 'DESTINATION_EXISTS' } }] } }));
  try { await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.click('Export PDF'); expect(p.button('Replace')).toBeDefined(); await p.change('Export format', 'png'); expect(p.button('Replace')).toBeUndefined(); expect(p.button('Save as…')).toBeUndefined(); } finally { p.close(); }
});

for (const invalid of ['', '  ', '.', '..', '../outside', 'a/b', 'a\\b', 'bad\u0001name', 'é'.repeat(101)]) it(`keeps invalid Save as name ${JSON.stringify(invalid)} local without a command`, async () => {
  const p = await panel(async url => url.endsWith('/export-directory') ? Response.json({ directory: '/tmp/owned' }) : Response.json({ ok: true, data: { conflicts: ['export.pdf'], results: [{ artboardId: goldenArtboard.id, ok: false, error: { code: 'DESTINATION_EXISTS' } }] } }));
  try {
    await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.click('Export PDF'); await p.click('Save as…');
    const input = p.container.querySelector<HTMLInputElement>('input[aria-label="File name"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, invalid); input.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(p.button('Save').disabled).toBe(true); expect(input.getAttribute('aria-invalid')).toBe('true'); await p.click('Save'); expect(p.requests.filter(request => request.url === '/commands')).toHaveLength(1);
    expect(p.container.textContent).not.toMatch(/UTF|bytes|control characters|INVALID_|EXPORT_NAME/);
  } finally { p.close(); }
});

it('prevents synchronous double Replace and permits no replay after a session change', async () => {
  let finish!: (response: Response) => void; let count = 0;
  const p = await panel(async url => {
    if (url.endsWith('/export-directory')) return Response.json({ directory: '/tmp/owned' });
    if (++count === 1) return Response.json({ ok: true, data: { results: [{ artboardId: goldenArtboard.id, ok: false, error: { code: 'DESTINATION_EXISTS' } }] } });
    return new Promise(resolve => { finish = resolve; });
  });
  try {
    await p.click('Choose folder'); await p.click('Export PNG'); const replace = p.button('Replace');
    await act(async () => { replace.click(); replace.click(); }); expect(count).toBe(2); expect(p.button('Exporting PNG…').disabled).toBe(true);
    await act(async () => finish(Response.json({ error: { code: 'SESSION_EXPIRED', message: 'private session detail' } }, { status: 401 })));
    expect(p.container.querySelectorAll('[aria-label="Export progress"]')).toHaveLength(1); expect(p.container.textContent).toContain('restore access'); expect(p.container.textContent).not.toContain('private session detail'); expect(p.button('Export PNG').disabled).toBe(true);
  } finally { p.close(); }
});

for (const field of ['PNG scale', 'Export scope', 'folder', 'selection', 'active board']) it(`invalidates old collision after changing ${field}`, async () => {
  let pick = 0;
  const p = await panel(async url => url.endsWith('/export-directory') ? Response.json({ directory: `/tmp/owned-${++pick}` }) : Response.json({ ok: true, data: { results: [{ artboardId: goldenArtboard.id, ok: false, error: { code: 'DESTINATION_EXISTS' } }] } }));
  try {
    if (field === 'selection') { await p.change('Export scope', 'selected'); await act(async () => p.container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()); }
    await p.click('Choose folder'); await p.click('Export PNG'); const stale = p.button('Replace'); expect(stale).toBeDefined();
    if (field === 'folder') await p.click('Change folder, owned-1');
    else if (field === 'selection') await act(async () => p.container.querySelector<HTMLInputElement>('input[type=checkbox]')!.click());
    else if (field === 'active board') { p.store.state = { ...p.store.state, active: { ...goldenArtboard, id: 'changed-board' } }; await p.render(); }
    else await p.change(field, field === 'PNG scale' ? '2' : 'all');
    expect(p.button('Replace')).toBeUndefined(); await act(async () => stale.click()); expect(p.requests.filter(request => request.url === '/commands')).toHaveLength(1);
  } finally { p.close(); }
});

it('shows successful files for metadata-only failure and offers Save as without unsafe Replace', async () => {
  const p = await panel(async url => url.endsWith('/export-directory') ? Response.json({ directory: '/tmp/owned' }) : Response.json({ error: { code: 'PARTIAL_FAILURE', message: 'private metadata body', details: { conflicts: ['manifest.json'], taskRevision: 99, results: [{ artboardId: goldenArtboard.id, ok: true, destination: '/tmp/owned/export.pdf' }], manifestError: { code: 'MANIFEST_WRITE_FAILED', message: 'private metadata body' } } } }, { status: 400 }));
  try { await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.click('Export PDF'); expect(p.container.textContent).toContain('PDF saved · 1 page'); expect(p.container.textContent).toContain('This name is used by another export. Choose Save as.'); expect(p.button('Replace')).toBeUndefined(); expect(p.button('Save as…')).toBeDefined(); expect(p.container.textContent).not.toMatch(/private metadata|manifest.json|99/); } finally { p.close(); }
});

it('never offers Replace for an unrelated metadata association', async () => {
  const p = await panel(async url => url.endsWith('/export-directory') ? Response.json({ directory: '/tmp/owned' }) : Response.json({ error: { code: 'EXPORT_METADATA_CONFLICT', message: 'private metadata body' } }, { status: 400 }));
  try { await p.click('Choose folder'); await p.click('Export PNG'); expect(p.button('Replace')).toBeUndefined(); expect(p.button('Save as…')).toBeDefined(); expect(p.container.textContent).toContain('This name is used by another export. Choose Save as.'); expect(p.container.textContent).not.toContain('private metadata'); } finally { p.close(); }
});

it('shows partial human outcomes and warns about uncertain cleanup without exposing paths', async () => {
  const p = await panel(async url => url.endsWith('/export-directory') ? Response.json({ directory: '/tmp/owned' }) : Response.json({ error: { code: 'CLEANUP_FAILED', message: 'private cleanup', details: { results: [{ artboardId: goldenArtboard.id, ok: true, destination: '/tmp/private.png' }, { artboardId: 'failed-board', ok: false, destination: '/tmp/private-failed.png', error: { code: 'CAPTURE_FAILED', message: 'raw capture body' } }], affectedDestinations: ['/tmp/private-backup'], rolledBack: false } } }, { status: 400 }));
  try { await p.click('Choose folder'); await p.click('Export PNG'); expect(p.container.textContent).toContain('1 of 2 artboards exported'); expect(p.container.textContent).toContain('Some files may remain in the selected folder. Check before retrying.'); expect(p.container.querySelector('details')!.textContent).toContain('Could not export this artboard.'); expect(p.container.textContent).not.toMatch(/CLEANUP_FAILED|CAPTURE_FAILED|private|raw capture|failed-board/); expect(p.button('Replace')).toBeUndefined(); } finally { p.close(); }
});

it('ignores a collision action synchronously after a form change before React commits', async () => {
  const p = await panel(async url => url.endsWith('/export-directory') ? Response.json({ directory: '/tmp/owned' }) : Response.json({ ok: true, data: { results: [{ artboardId: goldenArtboard.id, ok: false, error: { code: 'DESTINATION_EXISTS' } }] } }));
  try {
    await p.click('Choose folder'); await p.click('Export PNG'); const stale = p.button('Replace');
    const select = p.container.querySelector<HTMLSelectElement>('[aria-label="PNG scale"]')!;
    await act(async () => { select.value = '2'; select.dispatchEvent(new Event('change', { bubbles: true })); stale.click(); });
    expect(p.requests.filter(request => request.url === '/commands')).toHaveLength(1);
  } finally { p.close(); }
});

it('keeps structured unrelated metadata collisions Save as only even with duplicate rows', async () => {
  const p = await panel(async url => url.endsWith('/export-directory') ? Response.json({ directory: '/tmp/owned' }) : Response.json({ error: { code: 'EXPORT_METADATA_CONFLICT', message: 'private association', details: { results: [{ artboardId: goldenArtboard.id, ok: false, error: { code: 'DESTINATION_EXISTS' } }] } } }, { status: 400 }));
  try { await p.click('Choose folder'); await p.click('Export PNG'); expect(p.container.textContent).toContain('This name is used by another export. Choose Save as.'); expect(p.button('Replace')).toBeUndefined(); expect(p.button('Save as…')).toBeDefined(); } finally { p.close(); }
});

it('keeps a raced Save as collision explicit and applies a valid Unicode PNG prefix to the captured selection', async () => {
  const commands: { input: Record<string, unknown> }[] = [];
  const p = await panel(async (url, init) => {
    if (url.endsWith('/export-directory')) return Response.json({ directory: '/tmp/owned' });
    commands.push(JSON.parse(String(init!.body)));
    return Response.json({ ok: true, data: { results: [{ artboardId: goldenArtboard.id, ok: false, error: { code: 'DESTINATION_EXISTS' } }] } });
  });
  try {
    await p.click('Choose folder'); await p.change('Export scope', 'all'); await p.click('Export PNG'); await p.click('Save as…');
    const input = p.container.querySelector<HTMLInputElement>('input[aria-label="Image name prefix"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'é'.repeat(100)); input.dispatchEvent(new Event('input', { bubbles: true })); });
    expect(p.button('Save').disabled).toBe(false); await p.click('Save');
    expect(commands).toHaveLength(2); expect(commands[1]!.input).toMatchObject({ exportName: 'é'.repeat(100), overwrite: false, scale: 1, artboardIds: [goldenArtboard.id] });
    expect(p.button('Replace')).toBeDefined(); expect(p.button('Save as…')).toBeDefined(); expect(p.container.textContent).not.toMatch(/UUID|manifest|revision/);
    await p.click('Save as…'); await p.click('Cancel'); expect(commands).toHaveLength(2);
  } finally { p.close(); }
});

it('keeps a capture failure discoverable beside a grouped collision in a partial batch', async () => {
  const p = await panel(async url => url.endsWith('/export-directory') ? Response.json({ directory: '/tmp/owned' }) : Response.json({ ok: true, data: { results: [{ artboardId: goldenArtboard.id, ok: true }, { artboardId: 'duplicate', ok: false, error: { code: 'DESTINATION_EXISTS', message: 'private duplicate' } }, { artboardId: 'capture', ok: false, error: { code: 'CAPTURE_FAILED', message: 'private capture' } }] } }));
  try {
    const first = p.store.state.manifest!.variants[0]!;
    p.store.state = { ...p.store.state, manifest: { ...p.store.state.manifest!, variants: [{ ...first, artboards: [...first.artboards, { ...first.artboards[0]!, id: 'duplicate', name: 'Duplicate page' }, { ...first.artboards[0]!, id: 'capture', name: 'Failed page' }] }] } }; await p.render();
    await p.click('Choose folder'); await p.change('Export scope', 'all'); await p.click('Export PNG');
    expect(p.container.textContent).toContain('1 of 3 artboards exported'); expect(p.container.textContent).toContain('Images with these names already exist.'); expect(p.container.querySelector('details')!.textContent).toContain('Failed page: Could not export this artboard.'); expect(p.container.querySelectorAll('li')).toHaveLength(1); expect(p.container.textContent).not.toContain('private');
  } finally { p.close(); }
});


for (const [taskName, boardName, expected] of [
  ['中文 · 方案', '首页', '中文 · 方案 - 首页'],
  ['  .支付/流程:*?"<>|\\\u0001  ', '  核对.PDF ', '支付 流程 - 核对'],
  [' Same.pdf ', 'Same.PDF', 'Same'],
  [' ', ' ', 'Design - Artboard'],
  ['😀'.repeat(60), 'Long', '😀'.repeat(50)],
] as const) it(`exports a safe task and board based PDF name for ${JSON.stringify(taskName)}`, async () => {
  const commands: { input: Record<string, unknown> }[] = [];
  const p = await panel(async (url, init) => {
    if (url.endsWith('/export-directory')) return Response.json({ directory: '/tmp/owned' });
    commands.push(JSON.parse(String(init!.body))); return Response.json({ ok: true, data: { pageCount: 1, results: [{ artboardId: goldenArtboard.id, ok: true }] } });
  });
  try {
    const manifest = p.store.state.manifest!; const variant = manifest.variants[0]!;
    p.store.state = { ...p.store.state, active: { ...goldenArtboard, name: boardName }, manifest: { ...manifest, name: taskName, variants: [{ ...variant, artboards: [{ ...variant.artboards[0]!, name: boardName }] }] } }; await p.render();
    await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.click('Export PDF');
    expect(commands[0]!.input).toMatchObject({ exportName: expected, includeManifest: false, pdfLayout: 'pages', overwrite: false });
    expect(new TextEncoder().encode(String(commands[0]!.input.exportName)).length).toBeLessThanOrEqual(200);
  } finally { p.close(); }
});

for (const pages of [1, 5]) it(`reports actual ${pages} PDF pages for All-five and preserves that count after transport loss`, async () => {
  let count = 0; const commands: { input: Record<string, unknown> }[] = [];
  const p = await panel(async (url, init) => {
    if (url.endsWith('/export-directory')) return Response.json({ directory: '/tmp/owned' });
    commands.push(JSON.parse(String(init!.body))); if (++count > 1) throw new TypeError('disconnect');
    return Response.json({ ok: true, data: { pageCount: pages, results: Array.from({ length: 5 }, (_, i) => ({ artboardId: `board-${i}`, ok: true })) } });
  });
  try {
    const manifest = p.store.state.manifest!; const variant = manifest.variants[0]!;
    p.store.state = { ...p.store.state, manifest: { ...manifest, variants: [{ ...variant, artboards: Array.from({ length: 5 }, (_, i) => ({ ...variant.artboards[0]!, id: `board-${i}` })) }] } }; await p.render();
    await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.change('Export scope', 'all'); await p.click('Export PDF');
    expect(commands[0]!.input).toMatchObject({ exportName: 'Synthetic design', includeManifest: false, pdfLayout: 'canvas', artboardIds: ['board-0', 'board-1', 'board-2', 'board-3', 'board-4'] });
    expect(p.container.querySelector('[aria-label="Export progress"]')!.textContent).toBe(pages === 1 ? 'PDF saved · 1 page · 5 artboards' : 'PDF saved · 5 pages');
    await p.click('Export PDF'); expect(p.container.querySelector('[aria-label="Previous export"]')!.textContent).toBe(`Previous export: PDF · ${pages} ${pages === 1 ? 'page' : 'pages'} saved`);
    expect(p.container.textContent).not.toMatch(/manifest.json|revision|\/tmp\//);
  } finally { p.close(); }
});

for (const rename of ['task', 'board']) it(`invalidates replacement authority after ${rename} rename and captures the new name`, async () => {
  const commands: { input: Record<string, unknown> }[] = [];
  const p = await panel(async (url, init) => {
    if (url.endsWith('/export-directory')) return Response.json({ directory: '/tmp/owned' });
    commands.push(JSON.parse(String(init!.body))); return Response.json({ ok: true, data: { results: [{ artboardId: goldenArtboard.id, ok: false, error: { code: 'DESTINATION_EXISTS' } }] } });
  });
  try {
    await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.click('Export PDF'); const stale = p.button('Replace');
    const manifest = p.store.state.manifest!; const variant = manifest.variants[0]!;
    p.store.state = { ...p.store.state, manifest: { ...manifest, name: rename === 'task' ? 'Renamed task' : manifest.name, variants: [{ ...variant, artboards: [{ ...variant.artboards[0]!, name: rename === 'board' ? 'Renamed board' : goldenArtboard.name }] }] } }; await p.render();
    expect(p.button('Replace')).toBeUndefined(); expect(p.button('Save as…')).toBeUndefined(); await act(async () => stale.click()); expect(commands).toHaveLength(1);
    await p.click('Export PDF'); expect(commands[1]!.input).toMatchObject({ exportName: rename === 'task' ? 'Renamed task - Payment & review' : 'Synthetic design - Renamed board', overwrite: false });
  } finally { p.close(); }
});

it('bounds the incremented Save as suggestion by whole Unicode characters and preserves it for Replace', async () => {
  const commands: { input: Record<string, unknown> }[] = [];
  const p = await panel(async (url, init) => {
    if (url.endsWith('/export-directory')) return Response.json({ directory: '/tmp/owned' });
    commands.push(JSON.parse(String(init!.body))); return Response.json({ ok: true, data: { results: [{ artboardId: goldenArtboard.id, ok: false, error: { code: 'DESTINATION_EXISTS' } }] } });
  });
  try {
    p.store.state = { ...p.store.state, manifest: { ...p.store.state.manifest!, name: '😀'.repeat(50) } }; await p.render();
    await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.change('Export scope', 'all'); await p.click('Export PDF'); await p.click('Save as…');
    const input = p.container.querySelector<HTMLInputElement>('input[aria-label="File name"]')!;
    expect(input.value).toBe('😀'.repeat(49) + ' (2)'); expect(p.button('Save').disabled).toBe(false); await p.click('Save');
    expect(commands[1]!.input).toMatchObject({ exportName: '😀'.repeat(49) + ' (2)', overwrite: false });
    await p.click('Save as…'); expect(p.container.querySelector<HTMLInputElement>('input[aria-label="File name"]')!.value).toBe('😀'.repeat(49) + ' (3)'); await p.click('Cancel'); await p.click('Replace');
    expect(commands[2]!.input).toEqual({ ...commands[1]!.input, overwrite: true });
  } finally { p.close(); }
});

for (const selectedCount of [1, 2]) it(`names ${selectedCount} selected artboards by the selected design scope`, async () => {
  const commands: { input: Record<string, unknown> }[] = [];
  const p = await panel(async (url, init) => {
    if (url.endsWith('/export-directory')) return Response.json({ directory: '/tmp/owned' });
    commands.push(JSON.parse(String(init!.body))); return Response.json({ ok: true, data: { results: [] } });
  });
  try {
    const manifest = p.store.state.manifest!; const variant = manifest.variants[0]!;
    p.store.state = { ...p.store.state, manifest: { ...manifest, variants: [{ ...variant, artboards: [...variant.artboards, { ...variant.artboards[0]!, id: 'second', name: 'Second' }] }] } }; await p.render();
    await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.change('Export scope', 'selected');
    const checkboxes = [...p.container.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
    for (const checkbox of checkboxes.slice(0, selectedCount)) await act(async () => checkbox.click());
    await p.click('Export PDF'); expect(commands[0]!.input).toMatchObject({ exportName: selectedCount === 1 ? 'Synthetic design - Payment & review' : 'Synthetic design', pdfLayout: 'pages', includeManifest: false, artboardIds: selectedCount === 1 ? [goldenArtboard.id] : [goldenArtboard.id, 'second'] });
  } finally { p.close(); }
});

it('retains the sent name while pending and hides its late collision after a rename', async () => {
  let finish!: (response: Response) => void; const commands: { input: Record<string, unknown> }[] = [];
  const p = await panel(async (url, init) => {
    if (url.endsWith('/export-directory')) return Response.json({ directory: '/tmp/owned' });
    commands.push(JSON.parse(String(init!.body))); return new Promise(resolve => { finish = resolve; });
  });
  try {
    await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.click('Export PDF');
    p.store.state = { ...p.store.state, manifest: { ...p.store.state.manifest!, name: 'Renamed during export' } }; await p.render();
    await act(async () => finish(Response.json({ ok: true, data: { results: [{ artboardId: goldenArtboard.id, ok: false, destination: '/tmp/owned/Synthetic design - Payment & review.pdf', error: { code: 'DESTINATION_EXISTS' } }] } })));
    expect(commands[0]!.input.exportName).toBe('Synthetic design - Payment & review'); expect(p.button('Replace')).toBeUndefined(); expect(p.button('Save as…')).toBeUndefined();
    await p.click('Export PDF'); expect(commands[1]!.input.exportName).toBe('Renamed during export - Payment & review');
    await act(async () => finish(Response.json({ ok: true, data: { results: [] } })));
  } finally { p.close(); }
});

it('labels the canonical export PDF alias from the actual destination and increments numeric Save as names', async () => {
  const p = await panel(async url => url.endsWith('/export-directory') ? Response.json({ directory: '/tmp/owned' }) : Response.json({ ok: true, data: { results: [{ artboardId: goldenArtboard.id, ok: false, destination: '/tmp/owned/export.pdf', error: { code: 'DESTINATION_EXISTS' } }] } }));
  try {
    p.store.state = { ...p.store.state, manifest: { ...p.store.state.manifest!, name: 'Export' } }; await p.render();
    await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.change('Export scope', 'all'); await p.click('Export PDF');
    expect(p.container.textContent).toContain('export.pdf already exists.'); expect(p.container.textContent).not.toContain('Export.pdf already exists.'); await p.click('Save as…');
    const input = p.container.querySelector<HTMLInputElement>('input[aria-label="File name"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Draft (9)'); input.dispatchEvent(new Event('input', { bubbles: true })); });
    await p.click('Save'); await p.click('Save as…'); expect(p.container.querySelector<HTMLInputElement>('input[aria-label="File name"]')!.value).toBe('Draft (10)');
  } finally { p.close(); }
});

it('captures precise presentation and invalidates collision choices across pending theme and zoom changes', async () => {
  let finish!: (response: Response) => void;
  const p = await panel(async url => url.endsWith('/export-directory') ? Response.json({ directory: '/tmp/presentation' }) : new Promise(resolve => { finish = resolve; }));
  const collide = () => finish(Response.json({ error: { code: 'PARTIAL_FAILURE', details: { results: [{ artboardId: goldenArtboard.id, ok: false, destination: '/tmp/presentation/design.pdf', error: { code: 'DESTINATION_EXISTS' } }] } } }, { status: 400 }));
  try {
    await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.change('Export scope', 'all'); await p.click('Export PDF');
    expect(JSON.parse(String(p.requests.at(-1)!.init?.body)).input.canvasPresentation).toEqual({ theme: 'dark', zoom: .482260711 });
    await p.render({ theme: 'warm', zoom: .7134567 }); await act(async () => collide());
    expect(p.button('Replace')).toBeUndefined(); expect(p.button('Save as…')).toBeUndefined();
    await p.click('Export PDF'); await act(async () => collide()); expect(p.button('Replace')).toBeDefined();
    await p.click('Replace');
    expect(JSON.parse(String(p.requests.at(-1)!.init?.body)).input).toMatchObject({ overwrite: true, canvasPresentation: { theme: 'warm', zoom: .7134567 } });
    await act(async () => collide()); await p.render({ theme: 'light', zoom: .7134567 }); expect(p.button('Replace')).toBeUndefined();
  } finally { p.close(); }
});
it('does not revive a pending collision when presentation changes away and back', async () => {
  let finish!: (response: Response) => void;
  const p = await panel(async url => url.endsWith('/export-directory') ? Response.json({ directory: '/tmp/presentation' }) : new Promise(resolve => { finish = resolve; }));
  try {
    await p.click('Choose folder'); await p.change('Export format', 'pdf'); await p.change('Export scope', 'all'); await p.click('Export PDF');
    await p.render({ theme: 'warm', zoom: .482260711 }); await p.render({ theme: 'dark', zoom: .482260711 });
    await act(async () => finish(Response.json({ error: { code: 'PARTIAL_FAILURE', details: { results: [{ artboardId: goldenArtboard.id, ok: false, destination: '/tmp/presentation/design.pdf', error: { code: 'DESTINATION_EXISTS' } }] } } }, { status: 400 })));
    expect(p.button('Replace')).toBeUndefined(); expect(p.button('Save as…')).toBeUndefined();
  } finally { p.close(); }
});
