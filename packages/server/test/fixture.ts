import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach } from 'vitest';
import { setup } from '../../core/test/transaction-fixture.js';
import { startServer, stopServer } from '../src/index.js';
const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
export async function service(options = {}) {
  const state = await setup();
  const runtime = await startServer(state.project, options);
  cleanups.push(() => stopServer(state.project));
  const token = await readFile(join(state.project.runtimeRoot, state.project.projectHash, 'cli-token'), 'utf8');
  const origin = `http://127.0.0.1:${runtime.port}`;
  const cli = (path: string, body?: unknown) => fetch(origin + path, { headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) });
  const open = async () => { const response = await cli('/internal/open', { taskId: state.taskId }); const { url } = await response.json() as { url: string }; return url; };
  const browser = async () => {
    const response = await fetch(await open(), { redirect: 'manual' });
    const cookie = response.headers.get('set-cookie')!.split(';')[0]!;
    const session = await fetch(`${origin}/session`, { headers: { cookie } });
    const { csrf } = await session.json() as { csrf: string };
    return { cookie, csrf };
  };
  return { ...state, runtime, origin, token, cli, open, browser };
}
