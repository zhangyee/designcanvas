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
it('reads authenticated sanitized projection as text without parsing or executing markup', async () => {
  const requests: { path: string; init?: RequestInit }[] = [];
  const html = '<!doctype html><p>&lt;script&gt;example&lt;/script&gt;</p>';
  const client = createStudioClient(async (input, init) => {
    requests.push({ path: String(input), ...(init ? { init } : {}) });
    return new Response(String(input) === '/session' ? JSON.stringify({ taskId: 'task /1', csrf: 'secret' }) : html);
  });
  await client.bootstrap();
  expect(await client.projectionHtml('board /2')).toBe(html);
  expect(requests[1]!.path).toBe('/tasks/task%20%2F1/artboards/board%20%2F2/projection');
  expect(requests[1]!.init).toMatchObject({ credentials: 'same-origin', redirect: 'error', cache: 'no-store' });
});
it('classifies transport loss without replay or leaking request/browser details, preserving structured errors', async () => {
  let requests = 0;
  const client = createStudioClient(async () => { requests++; if (requests === 1) return Response.json({ taskId: 'task', csrf: 'secret' }); throw new TypeError('private browser body'); });
  await client.bootstrap();
  await expect(client.command('export png', { outputDirectory: '/private/destination' })).rejects.toMatchObject({ code: 'NETWORK_ERROR', message: expect.stringContaining('local DesignCanvas service') });
  expect(requests).toBe(2);
  const structured = createStudioClient(async url => String(url) === '/session' ? Response.json({ taskId: 'task', csrf: 'secret' }) : Response.json({ error: { code: 'PARTIAL_FAILURE', message: 'Partial', details: { results: [] } } }, { status: 400 }));
  await structured.bootstrap(); await expect(structured.command('export png', {})).rejects.toMatchObject({ code: 'PARTIAL_FAILURE', details: { results: [] } });
  for (const [status, code] of [[401, 'SESSION_EXPIRED'], [403, 'FORBIDDEN']] as const) {
    await expect(createStudioClient(async () => new Response('denied', { status })).bootstrap()).rejects.toMatchObject({ code });
  }
});
it('probes the existing session read-only without rebinding another task or CSRF token', async () => {
  let calls = 0; const requests: { path: string; init?: RequestInit }[] = [];
  const client = createStudioClient(async (url, init) => {
    requests.push({ path: String(url), ...(init ? { init } : {}) }); calls++;
    return Response.json(calls === 1 ? { taskId: 'original', csrf: 'original-token' } : calls === 2 ? { taskId: 'other', csrf: 'other-token' } : { ok: true, data: {} });
  });
  await client.bootstrap(); await expect(client.probeConnection()).rejects.toMatchObject({ code: 'SESSION_CHANGED' });
  await client.command('export png', {});
  expect(requests.map(r => r.path)).toEqual(['/session', '/session', '/commands']);
  expect(requests[1]!.init?.method ?? 'GET').toBe('GET');
  expect(requests[2]!.init?.headers).toMatchObject({ 'x-csrf-token': 'original-token' });
  expect(JSON.parse(String(requests[2]!.init?.body)).input.taskId).toBe('original');
});
it('selects an export directory through only the authenticated task-scoped POST', async () => {
  const requests: { path: string; init?: RequestInit }[] = [];
  const client = createStudioClient(async (url, init) => { requests.push({ path: String(url), ...(init ? { init } : {}) }); return Response.json(String(url) === '/session' ? { taskId: 'task /1', csrf: 'secret' } : { directory: '/tmp/设计' }); });
  await client.bootstrap(); expect(await client.chooseExportDirectory()).toEqual({ directory: '/tmp/设计' });
  expect(requests[1]).toMatchObject({ path: '/tasks/task%20%2F1/export-directory', init: { method: 'POST', headers: { 'x-csrf-token': 'secret' } } });
  expect(requests[1]!.init?.body).toBeUndefined();
});
for (const status of [200, 400]) it(`normalizes response-body stream transport loss after ${status} headers without replay`, async () => {
  let requests = 0; let chunks = 0;
  const response = new Response(new ReadableStream<Uint8Array>({ pull(controller) { if (chunks++ === 0) controller.enqueue(new TextEncoder().encode('{"ok":')); else controller.error(new TypeError('private stream diagnostic')); } }), { status, headers: { 'content-type': 'application/json' } });
  const client = createStudioClient(async () => { requests++; return requests === 1 ? Response.json({ taskId: 'task', csrf: 'secret' }) : response; });
  await client.bootstrap();
  await expect(client.command('export png', { outputDirectory: '/private/destination' })).rejects.toMatchObject({ code: 'NETWORK_ERROR', message: 'Cannot reach the local DesignCanvas service. Check the connection before retrying.' });
  expect(response.bodyUsed).toBe(true); expect(requests).toBe(2);
});
it('keeps invalid JSON and invalid command envelopes separate from transport errors', async () => {
  for (const [body, status, expected] of [['not json', 200, { name: 'SyntaxError' }], ['not json', 400, { code: 'HTTP_ERROR' }], ['{}', 200, { message: 'Studio command failed' }]] as const) {
    const client = createStudioClient(async url => url === '/session' ? Response.json({ taskId: 'task', csrf: 'secret' }) : new Response(body, { status }));
    await client.bootstrap();
    const error = await client.command('export png', {}).catch(failure => failure as Error & { code?: string });
    expect(error).toMatchObject(expected); expect((error as { code?: string }).code).not.toBe('NETWORK_ERROR');
  }
});
