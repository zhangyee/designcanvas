import { expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { setup } from '../../core/test/transaction-fixture.js';
import { service } from './fixture.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withTaskLock } from '@designcanvas/core';

it('records activity only after a successful open redemption, never invalid expired or replayed tokens', async () => {
  const f = await setup(); const activity = vi.fn(); const busy = vi.fn(); const origin = 'http://127.0.0.1:1234';
  const server = createApp(f.project, { token: 'secret', origin: () => origin, stop: () => {}, activity, busy, log: async () => {}, browserTokenMs: 100 });
  const request = (path: string, init?: RequestInit) => server.app.request(path.startsWith('http') ? path : origin + path, { ...init, headers: { ...init?.headers, host: '127.0.0.1:1234' } });
  const issue = async () => { const response = await request('/internal/open', { method: 'POST', headers: { authorization: 'Bearer secret', 'content-type': 'application/json' }, body: JSON.stringify({ taskId: f.taskId }) }); return (await response.json() as { url: string }).url; };
  try {
    const url = await issue(); activity.mockClear(); busy.mockClear();
    expect((await request('/open?t=invalid')).status).toBe(401); expect(activity).not.toHaveBeenCalled(); expect(busy).not.toHaveBeenCalled();
    expect((await request(url)).status).toBe(303); expect(activity).toHaveBeenCalled(); activity.mockClear(); busy.mockClear();
    expect((await request(url)).status).toBe(401); expect(activity).not.toHaveBeenCalled(); expect(busy).not.toHaveBeenCalled();
    const expired = await issue(); activity.mockClear(); busy.mockClear(); vi.useFakeTimers(); vi.setSystemTime(Date.now() + 200);
    expect((await request(expired)).status).toBe(401); expect(activity).not.toHaveBeenCalled(); expect(busy).not.toHaveBeenCalled();
    expect((await request('/internal/open', { method: 'POST', headers: { authorization: 'Bearer secret', origin: 'https://evil.test' } })).status).toBe(401); expect(activity).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); server.dispose(); }
});

it('invalid open attempts cannot postpone the real runtime idle shutdown', async () => {
  const s = await service({ idleMs: 200 }); let rejected = 0; let closed = false;
  const deadline = Date.now() + 800;
  while (Date.now() < deadline) {
    try { expect((await fetch(`${s.origin}/open?t=invalid`)).status).toBe(401); rejected++; }
    catch (error) { if (!(error instanceof TypeError)) throw error; closed = true; break; }
    await new Promise(resolve => setTimeout(resolve, 35));
  }
  expect(rejected).toBeGreaterThan(1); expect(closed).toBe(true);
  // Socket closure precedes the runtime's asynchronous descriptor/lock cleanup.
  // Join it before the fixture removes its directory; do not race teardown.
  const descriptor = join(s.project.runtimeRoot, s.project.projectHash, 'server.json');
  for (let index = 0; index < 100; index++) {
    try { await readFile(descriptor); } catch (error) { if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') break; throw error; }
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  await withTaskLock(s.project, '00000000-0000-4000-8000-000000000000', async () => {});
});
