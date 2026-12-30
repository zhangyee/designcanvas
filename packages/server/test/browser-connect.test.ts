import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { createTask } from '@designcanvas/core';
import { expect, it } from 'vitest';
import { connectEmbeddedBrowser } from '../../cli/src/hosts/embedded.js';
import { service } from './fixture.js';

async function browserPage(origin: string) {
  const page = await fetch(origin + '/connect');
  expect(page.status).toBe(200);
  const cookieHeader = page.headers.get('set-cookie');
  expect(cookieHeader).toContain('HttpOnly');
  expect(cookieHeader).toContain('SameSite=Strict');
  const cookie = cookieHeader!.split(';')[0]!;
  const body = await page.text();
  const connectionId = body.match(/<code id="connection-id">([0-9a-f-]+)<\/code>/)?.[1];
  expect(connectionId).toBeDefined();
  expect(body).not.toContain(cookie.split('=')[1]);
  const redeem = (headers: Record<string, string> = { cookie, origin }) => fetch(origin + '/connect/redeem', {
    method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ connectionId }),
  });
  return { connectionId, cookie, redeem };
}

it('attaches only the authorized tab to the selected Studio task without a navigation credential', async () => {
  const s = await service();
  const primary = await browserPage(s.origin);
  const other = await browserPage(s.origin);
  expect(primary.connectionId).not.toBe(other.connectionId);
  const request = { taskId: s.taskId, connectionId: primary.connectionId };
  const claim = () => s.cli('/internal/connect', request);
  expect((await primary.redeem()).status).toBe(202);
  expect((await fetch(s.origin + '/connect', { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
  expect((await fetch(s.origin + '/internal/connect', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) })).status).toBe(401);
  expect((await s.cli('/internal/connect', { ...request, connectionId: randomUUID() })).status).toBe(404);
  expect(await (await claim()).json()).toEqual({ opened: false });
  expect((await primary.redeem({ origin: s.origin })).status).toBe(403);
  expect((await primary.redeem({ cookie: other.cookie, origin: s.origin })).status).toBe(403);
  expect((await primary.redeem({ origin: 'https://example.invalid' })).status).toBe(403);
  expect((await other.redeem()).status).toBe(202);
  const authorized = await primary.redeem();
  expect(authorized.status).toBe(200);
  expect(await authorized.json()).toEqual({ taskId: s.taskId });
  expect((await primary.redeem()).status).toBe(403);
  expect(await (await claim()).json()).toEqual({ opened: false });
  const sessionCookie = authorized.headers.getSetCookie().find(value => value.startsWith('dc-session-'))!.split(';')[0]!;
  const session = await fetch(s.origin + '/session', { headers: { cookie: sessionCookie } });
  expect(await session.json()).toMatchObject({ taskId: s.taskId, projectHash: s.project.projectHash });
  expect(await (await claim()).json()).toEqual({ opened: true });
  expect((await other.redeem()).status).toBe(202);
});

it('rejects a Studio task URL when the browser cookie belongs to another task', async () => {
  const s = await service();
  const first = await s.browser();
  const second = await createTask(s.project, { name: 'Other task' });
  const studio = (taskId: string) => fetch(s.origin + '/studio?taskId=' + taskId, { headers: { cookie: first.cookie } });
  expect((await studio(s.taskId)).status).toBe(200);
  expect((await studio(second.taskId)).status).toBe(403);
});

it('bounds a browser attachment even when a loopback response stalls after its headers', async () => {
  const s = await service();
  let received = false;
  const stalled = createServer((request, response) => {
    received = request.method === 'POST' && request.url === '/internal/connect';
    response.writeHead(200, { 'content-type': 'application/json' });
    response.write('{');
  });
  await new Promise<void>(resolve => stalled.listen(0, '127.0.0.1', resolve));
  try {
    const address = stalled.address();
    if (!address || typeof address === 'string') throw new Error('Expected test loopback listener');
    await expect(connectEmbeddedBrowser(s.project, { ...s.runtime, port: address.port }, { taskId: s.taskId, connectionId: randomUUID() })).rejects.toMatchObject({ code: 'OPEN_TIMEOUT', retryable: true });
    expect(received).toBe(true);
  } finally {
    await new Promise<void>(resolve => { stalled.close(() => resolve()); stalled.closeAllConnections(); });
  }
}, 25_000);

it('confirms only the exact one-time system launch after Studio loads the intended task', async () => {
  const s = await service();
  const issue = async () => (await s.cli('/internal/open', { taskId: s.taskId, browser: 'system' })).json() as Promise<{ url: string; connectionId: string }>;
  const launch = await issue();
  const other = await issue();
  const status = async (connectionId: string) => (await s.cli('/internal/connect', { taskId: s.taskId, connectionId })).json();
  const unrelated = await s.browser();
  expect(unrelated.cookie).toBeTruthy();
  expect(await status(launch.connectionId)).toEqual({ opened: false });
  const forged = await fetch(s.origin + '/connect/redeem', {
    method: 'POST', headers: { origin: s.origin, 'content-type': 'application/json' },
    body: JSON.stringify({ connectionId: launch.connectionId }),
  });
  expect(forged.status).toBe(403);
  const redirect = await fetch(launch.url, { redirect: 'manual' });
  expect(redirect.status).toBe(303);
  expect(redirect.headers.get('location')).toBe('/studio?taskId=' + s.taskId);
  expect((await fetch(launch.url, { redirect: 'manual' })).status).toBe(401);
  const cookie = redirect.headers.get('set-cookie')!.split(';')[0]!;
  const session = (taskId: string) => fetch(s.origin + '/session?taskId=' + taskId, { headers: { cookie } });
  expect((await session(randomUUID())).status).toBe(403);
  expect(await status(launch.connectionId)).toEqual({ opened: false });
  expect(await (await session(s.taskId)).json()).toMatchObject({ taskId: s.taskId });
  expect(await status(launch.connectionId)).toEqual({ opened: true });
  expect(await status(other.connectionId)).toEqual({ opened: false });
});
