import { readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { setup } from '../../core/test/transaction-fixture.js';
import { createApp } from '../src/app.js';
async function fixture() {
  const state = await setup(); let calls = 0; let directory: string | null = '/tmp/设计'; const logs: unknown[] = [];
  const origin = 'http://127.0.0.1:12345';
  const { app, dispose } = createApp(state.project, { token: 'secret', origin: () => origin, stop() {}, activity() {}, busy() {}, log: async e => { logs.push(e); }, chooseExportDirectory: async () => { calls++; return { directory }; } });
  const request = (path: string, init: RequestInit = {}) => app.request(origin + path, { ...init, headers: { host: '127.0.0.1:12345', ...init.headers } });
  const issued = await (await request('/internal/open', { method: 'POST', headers: { authorization: 'Bearer secret', 'content-type': 'application/json' }, body: JSON.stringify({ taskId: state.taskId }) })).json() as { url: string };
  const redeemed = await request(new URL(issued.url).pathname + new URL(issued.url).search); const cookie = redeemed.headers.get('set-cookie')!.split(';')[0]!;
  const session = await (await request('/session', { headers: { cookie } })).json() as { csrf: string };
  const headers = { cookie, origin, 'x-csrf-token': session.csrf }; const path = `/tasks/${state.taskId}/export-directory`;
  return { ...state, request, dispose, headers, path, calls: () => calls, cancel: () => { directory = null; }, logs };
}
it('rejects every authorization and task boundary before native selection, and GET never opens UI', async () => {
  const f = await fixture();
  try {
    for (const headers of [{ ...f.headers, host: 'evil.test' }, { ...f.headers, cookie: '' }, { ...f.headers, origin: 'https://evil.test' }, { ...f.headers, origin: '' }, { ...f.headers, 'x-csrf-token': '' }]) expect((await f.request(f.path, { method: 'POST', headers })).status).toBe(403);
    expect((await f.request('/tasks/00000000-0000-4000-8000-000000000001/export-directory', { method: 'POST', headers: f.headers })).status).toBe(403);
    expect((await f.request(f.path, { headers: f.headers })).status).toBe(404); expect(f.calls()).toBe(0);
    const manifest = join(f.project.dataRoot, 'tasks', f.taskId, 'task.json'); const original = await readFile(manifest, 'utf8');
    await writeFile(manifest, JSON.stringify({ ...JSON.parse(original), schemaVersion: 2 }));
    expect((await f.request(f.path, { method: 'POST', headers: f.headers })).status).toBe(400); expect(f.calls()).toBe(0);
    await rm(manifest);
    expect((await f.request(f.path, { method: 'POST', headers: f.headers })).status).toBe(400); expect(f.calls()).toBe(0);
  } finally { f.dispose(); }
});
it('selects or cancels once with no task writes, export execution or path diagnostics', async () => {
  const f = await fixture();
  try {
    const root = join(f.project.dataRoot, 'tasks', f.taskId); const files = await readdir(root); const before = await readFile(join(root, 'task.json'));
    expect(await (await f.request(f.path, { method: 'POST', headers: f.headers })).json()).toEqual({ directory: '/tmp/设计' });
    expect(f.calls()).toBe(1); f.cancel();
    expect(await (await f.request(f.path, { method: 'POST', headers: f.headers })).json()).toEqual({ directory: null });
    expect(f.calls()).toBe(2); expect(await readdir(root)).toEqual(files); expect(await readFile(join(root, 'task.json'))).toEqual(before); expect(f.logs).toEqual([]);
  } finally { f.dispose(); }
});
