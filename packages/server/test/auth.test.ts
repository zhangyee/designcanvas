import { expect, it } from 'vitest';
import { request } from 'node:http';
import { service } from './fixture.js';
import { openProject } from '../../core/src/index.js';
it('returns only a stable opaque project identity with the authenticated session', async () => {
  const first = await service(); const second = await service();
  const identities = [];
  for (const s of [first, second]) {
    const browser = await s.browser();
    const value = await (await fetch(s.origin + '/session', { headers: { cookie: browser.cookie } })).json() as Record<string, unknown>;
    expect(value).toEqual({ taskId: s.taskId, csrf: browser.csrf, projectHash: openProject(s.project.root).projectHash });
    expect(JSON.stringify(value)).not.toContain(s.project.root);
    expect(value.projectHash).toMatch(/^[a-f0-9]{64}$/); identities.push(value.projectHash);
    expect((await fetch(s.origin + '/session')).status).toBe(401);
  }
  expect(identities[0]).not.toBe(identities[1]);
});
it('redeems a short-lived token once, strips the URL and uses a strict HttpOnly cookie', async () => {
  const s = await service(); const url = await s.open();
  const response = await fetch(url, { redirect: 'manual' });
  expect(response.status).toBe(303); expect(response.headers.get('location')).not.toContain('t=');
  expect(response.headers.get('set-cookie')).toMatch(/HttpOnly/); expect(response.headers.get('set-cookie')).toMatch(/SameSite=Strict/);
  expect(response.headers.get('referrer-policy')).toBe('no-referrer');
  expect((await fetch(url, { redirect: 'manual' })).status).toBe(401);
});
it('keeps different project sessions independent on the shared loopback hostname', async () => {
  const first = await service(); const a = await first.browser();
  const second = await service(); const b = await second.browser();
  expect(a.cookie.split('=')[0]).not.toBe(b.cookie.split('=')[0]);
  const cookie = `${a.cookie}; ${b.cookie}`;
  expect((await fetch(first.origin + '/session', { headers: { cookie } })).status).toBe(200);
  expect((await fetch(second.origin + '/session', { headers: { cookie } })).status).toBe(200);
});
it('expires unused browser tokens and sessions', async () => {
  const s = await service({ browserTokenMs: 250, sessionMs: 250 });
  const browser = await s.browser(); const url = await s.open(); await new Promise(resolve => setTimeout(resolve, 400));
  expect((await fetch(url, { redirect: 'manual' })).status).toBe(401);
  expect((await fetch(s.origin + '/commands', { method: 'POST', headers: { cookie: browser.cookie, origin: s.origin, 'x-csrf-token': browser.csrf }, body: '{}' })).status).toBe(403);
});
it('requires browser session, exact Origin and CSRF for writes and rejects bearer cookies and hostile Hosts', async () => {
  const s = await service(); const b = await s.browser();
  const headers = { cookie: b.cookie, origin: s.origin, 'x-csrf-token': b.csrf, 'content-type': 'application/json' };
  const body = JSON.stringify({ command: 'task rename', input: { schemaVersion: 1, taskId: s.taskId, baseTaskRevision: 1, name: 'Updated' } });
  for (const bad of [{ ...headers, origin: 'https://evil.test' }, { ...headers, origin: '' }, { ...headers, 'x-csrf-token': '' }, { ...headers, cookie: '' }, { ...headers, cookie: `dc-session=${s.token}` }]) expect((await fetch(s.origin + '/commands', { method: 'POST', headers: bad, body })).status).toBe(403);
  expect((await fetch(s.origin + '/commands', { method: 'POST', headers, body })).status).toBe(200);
  expect((await fetch(s.origin + '/internal/command', { method: 'POST', headers, body })).status).toBe(401);
  const hostStatus = await new Promise<number | undefined>((resolve, reject) => { const req = request(s.origin + '/health', { headers: { host: 'evil.test', authorization: `Bearer ${s.token}` } }, res => { res.resume(); resolve(res.statusCode); }); req.on('error', reject); req.end(); });
  expect(hostStatus).toBe(403);
  expect((await fetch(s.origin + '/health')).status).toBe(401);
});
