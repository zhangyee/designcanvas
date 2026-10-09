import { expect, it } from 'vitest';
import { createStudioClient } from '../src/api/client.js';
it('boots from the authenticated session and scopes all reads/commands to that task with same-origin credentials', async () => {
  const requests: { path: string; init?: RequestInit }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const path = String(input); requests.push({ path, ...(init ? { init } : {}) });
    return new Response(JSON.stringify(path === '/session' ? { taskId: 'session-task', csrf: 'csrf-secret' } : path.endsWith('/manifest') ? { variants: [] } : { ok: true, data: { artboard: { id: 'board' } } }), { headers: { 'content-type': 'application/json' } });
  };
  const client = createStudioClient(fetcher);
  await client.bootstrap(); await client.manifest(); await client.artboard('board');
  expect(requests.map(request => request.path)).toEqual(['/session', '/tasks/session-task/manifest', '/commands']);
  expect(requests.every(request => request.init?.credentials === 'same-origin' && request.init.redirect === 'error')).toBe(true);
  expect(requests[2]!.init!.headers).toMatchObject({ 'x-csrf-token': 'csrf-secret' });
  expect(JSON.parse(requests[2]!.init!.body as string)).toEqual({ command: 'context', input: { schemaVersion: 1, taskId: 'session-task', artboardId: 'board' } });
});
it('rejects failed sessions and server command failures', async () => {
  const client = createStudioClient(async () => new Response('denied', { status: 401 }));
  await expect(client.bootstrap()).rejects.toThrow('401');
  await expect(client.manifest()).rejects.toThrow('session');
});
