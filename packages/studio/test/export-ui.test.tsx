import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { App } from '../src/App.js';
import { createStudioClient } from '../src/api/client.js';
import { goldenArtboard } from './fixtures/golden-corpus.js';

it('exposes export controls and a truthful unsupported native response through the real client', async () => {
  const manifest = { schemaVersion: 1, taskId: '10000000-0000-4000-8000-000000000001', taskRevision: 1, name: 'Design', briefObject: 'a'.repeat(64), nextVariantNumber: 2, snapshots: [], updatedAt: '2026-10-10T00:00:00.000Z', variants: [{ id: '10000000-0000-4000-8000-000000000002', number: 1, name: 'First', artboards: [{ id: goldenArtboard.id, name: goldenArtboard.name, semanticSlot: goldenArtboard.semanticSlot, object: 'b'.repeat(64) }] }] };
  const client = createStudioClient(async (url, init) => {
    if (url === '/session') return new Response(JSON.stringify({ taskId: manifest.taskId, csrf: 'secret' }));
    if (String(url).endsWith('/manifest')) return new Response(JSON.stringify(manifest));
    const body = JSON.parse(String(init?.body)) as { command: string };
    if (body.command === 'comments list') return new Response(JSON.stringify({ ok: true, data: { revision: 0, comments: [], staleIds: [] } }));
    if (body.command === 'view set') return new Response(JSON.stringify({ ok: true, data: { ok: true } }));
    if (body.command.startsWith('export ')) return new Response(JSON.stringify({ ok: false, error: { code: 'UNSUPPORTED_PLATFORM', message: 'Native export requires macOS 14 or newer', retryable: false } }), { status: 400 });
    return new Response(JSON.stringify({ ok: true, data: body.command === 'brief show' ? { schemaVersion: 1, goal: 'Export synthetic design', audience: 'Reviewers', designType: 'web', target: { width: 800, height: 600 }, artboards: [{ name: goldenArtboard.name, semanticSlot: goldenArtboard.semanticSlot, width: 800, height: 600 }], designSystem: [], assets: [], preserve: [], mayChange: [], contentAssumptions: [], navigation: [], missingAssets: [], confirmed: true } : { artboard: goldenArtboard } }));
  });
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
  try {
    await act(async () => root.render(<App client={client} />));
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Task menu"]')!.click());
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Export"]')!.click());
    const button = [...container.querySelectorAll('button')].find(item => item.textContent === 'Export artboards');
    expect(button).toBeDefined();
    const destination = container.querySelector<HTMLInputElement>('[aria-label="Export destination"]')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(destination, '/private/tmp/export-ui'); destination.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => button!.click());
    expect(container.textContent).toContain('UNSUPPORTED_PLATFORM'); expect(container.textContent).toContain('Native export requires macOS 14');
    expect(container.textContent).not.toContain('1 of 1 artboards exported');
  } finally { act(() => root.unmount()); container.remove(); }
});
