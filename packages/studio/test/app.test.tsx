import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { App } from '../src/App.js';
import { createStudioClient } from '../src/api/client.js';
import { wrapperArtboard, goldenArtboard } from './fixtures/golden-corpus.js';
it('loads the session task and mounts exactly one editor when navigating canonical artboards', async () => {
  const second = { ...goldenArtboard, id: '10000000-0000-4000-8000-000000000002', name: 'Second artboard' };
  const docs = [wrapperArtboard, second];
  const client = createStudioClient(async (input, init) => {
    const body = init?.body ? JSON.parse(init.body as string) : undefined;
    const value = input === '/session' ? { taskId: 'task', csrf: 'secret' } : String(input).endsWith('/manifest') ? { name: 'Session design', variants: [{ id: 'variant', name: 'Option 1', artboards: docs.map(doc => ({ id: doc.id, name: doc.name })) }] } : { ok: true, data: { artboard: docs.find(doc => doc.id === body.input.artboardId) } };
    return new Response(JSON.stringify(value));
  });
  const container = document.createElement('div'); document.body.append(container); const root = createRoot(container);
  await act(async () => root.render(<App client={client} />));
  expect(container.textContent).toContain('Session design');
  expect(container.querySelectorAll('.gjs-editor')).toHaveLength(1);
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Task menu"]')!.click());
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Properties"]')!.click());
  const secondButton = [...container.querySelectorAll('button')].find(button => button.textContent?.startsWith('Second artboard'))!;
  await act(async () => secondButton.click());
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(container.querySelector('[aria-label="Editor: Second artboard"]')).not.toBeNull();
  expect(container.querySelectorAll('.gjs-editor')).toHaveLength(1);
  act(() => root.unmount()); container.remove();
});
