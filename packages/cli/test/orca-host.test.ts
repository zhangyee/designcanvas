import { randomUUID } from 'node:crypto';
import { chmod, readFile, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { openProject } from '@designcanvas/core';
import { getRuntime, runtimeToken, startServer, stopServer } from '../../server/src/index.js';
import { fixture } from './cli-fixture.js';
import { internalRequest } from '../src/server-client.js';
import { openInOrca, orcaJson, resolveOrcaCommand } from '../src/hosts/orca.js';
import { clearOpenSessions, readOpenSessions, writeOpenSession } from '../src/hosts/open-sessions.js';
const fake = resolve('packages/cli/test/fixtures/fake-orca.mjs');
afterEach(() => vi.unstubAllEnvs());
async function setup(mode = 'create') {
  const f = await fixture(); const log = join(f.root, 'orca.jsonl'); const context = openProject(f.project, { runtimeRoot: f.runtime });
  vi.stubEnv('FAKE_ORCA_PROJECT', context.root); vi.stubEnv('ORCA_CLI_COMMAND', fake); vi.stubEnv('FAKE_ORCA_LOG', log); vi.stubEnv('FAKE_ORCA_MODE', mode);
  const calls = async (): Promise<string[][]> => (await readFile(log, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  return { ...f, project: context.root, log, calls, context };
}
it('resolves the override verbatim and uses the safe Linux executable', () => {
  expect(resolveOrcaCommand({ ORCA_CLI_COMMAND: '/a directory/orca' }, 'linux')).toBe('/a directory/orca');
  expect(resolveOrcaCommand({}, 'darwin')).toBe('orca');
  expect(resolveOrcaCommand({}, 'linux')).toBe('orca-ide');
});
it('creates a new Studio tab and passes shell metacharacters as literal arguments', async () => {
  const f = await setup(); const url = 'http://127.0.0.1:5100/open;$(touch%20bad)?t=secret';
  expect(await openInOrca({ url, worktree: 'current', port: 5100 })).toEqual({ browserPageId: 'page-1', reused: false });
  expect(await f.calls()).toContainEqual(['tab', 'create', '--url', 'about:blank', '--worktree', 'current', '--json']);
  expect(await f.calls()).toContainEqual(['goto', '--page', 'page-1', '--url', 'http://127.0.0.1:5100/open;$(touch%20bad)?t=REDACTED', '--worktree', 'current', '--json']);
});
it('reuses only a matching loopback port tab and navigates by stable page id', async () => {
  const f = await setup('reuse'); const url = 'http://127.0.0.1:5100/open?t=secret';
  expect(await openInOrca({ url, worktree: 'current', port: 5100 })).toEqual({ browserPageId: 'page-1', reused: true });
  expect(await f.calls()).toContainEqual(['goto', '--page', 'page-1', '--url', 'http://127.0.0.1:5100/open?t=REDACTED', '--worktree', 'current', '--json']);
  expect((await f.calls()).filter(call => call[0] === 'goto' && !call.includes('--help'))).toHaveLength(1);
});
it('preserves a tab when token redemption times out', async () => {
  const f = await setup('timeout');
  await expect(openInOrca({ url: 'http://127.0.0.1:5100/open?t=secret', worktree: 'current', port: 5100, timeoutMs: 100 })).rejects.toMatchObject({ code: 'OPEN_TIMEOUT' });
  expect((await f.calls()).some(call => call[0] === 'tab' && call[1] === 'close' && !call.includes('--help'))).toBe(false);
});
it.each(['current-fails', 'wrong-current', 'list-current-fails'])('retries the explicit local project path when current selection is unusable (%s)', async mode => {
  const f = await setup(mode);
  await openInOrca({ url: 'http://127.0.0.1:5100/open?t=secret', worktree: f.project, port: 5100 });
  expect(await f.calls()).toContainEqual(['goto', '--page', 'page-1', '--url', 'http://127.0.0.1:5100/open?t=REDACTED', '--worktree', `path:${f.project}`, '--json']);
});
it('rejects a remote worktree before exposing a localhost token', async () => {
  const f = await setup('remote');
  await expect(openInOrca({ url: 'http://127.0.0.1:5100/open?t=secret', worktree: f.project, port: 5100 })).rejects.toMatchObject({ code: 'OPEN_FAILED', message: expect.stringMatching(/remote/i) });
  expect((await f.calls()).flat()).not.toContain('--url');
});
it.each([['dead', 'ORCA_RUNTIME_UNAVAILABLE'], ['failed', 'OPEN_FAILED'], ['unsupported', 'ORCA_UNSUPPORTED_VERSION'], ['malformed', 'OPEN_FAILED']] as const)('maps %s failures without exposing child output', async (mode, code) => {
  await setup(mode);
  const error = await openInOrca({ url: 'http://127.0.0.1:5100/open?t=secret', worktree: 'current', port: 5100 }).catch(error => error);
  expect(error).toMatchObject({ code }); expect(String(error) + JSON.stringify(error)).not.toMatch(/secret|SECRET_FROM_ERROR|127\.0\.0\.1/);
});
it('maps missing executables and bounded subprocess timeouts', async () => {
  await setup('hang');
  await expect(orcaJson('tab list', [], { timeoutMs: 50 })).rejects.toMatchObject({ code: 'OPEN_TIMEOUT' });
  vi.stubEnv('ORCA_CLI_COMMAND', '/missing/orca');
  await expect(orcaJson('tab list', [])).rejects.toMatchObject({ code: 'ORCA_UNAVAILABLE' });
});
it('atomically records private per-task sessions without losing concurrent opens', async () => {
  const f = await setup(); const a = { taskId: randomUUID(), browserPageId: 'page-a', port: 5100, openedAt: '2026-10-23T00:00:00.000Z' };
  const b = { ...a, taskId: randomUUID(), browserPageId: 'page-b' };
  await Promise.all([writeOpenSession(f.context, a), writeOpenSession(f.context, b)]);
  expect(await readOpenSessions(f.context)).toEqual(expect.arrayContaining([a, b]));
  await writeOpenSession(f.context, { ...a, browserPageId: 'page-c' });
  expect(await readOpenSessions(f.context)).toHaveLength(2);
  const directory = join(f.runtime, f.context.projectHash);
  expect((await stat(directory)).mode & 0o777).toBe(0o700);
  expect((await stat(join(directory, 'open-sessions.json'))).mode & 0o777).toBe(0o600);
  expect(await readdir(directory)).toEqual(expect.arrayContaining(['open-sessions.json']));
  await clearOpenSessions(f.context); expect(await readOpenSessions(f.context)).toEqual([]);
});
it('rejects session file symlinks and insecure file permissions', async () => {
  const f = await setup(); const session = { taskId: randomUUID(), browserPageId: 'page', port: 5100, openedAt: '2026-10-23T00:00:00.000Z' };
  await writeOpenSession(f.context, session);
  const path = join(f.runtime, f.context.projectHash, 'open-sessions.json');
  await chmod(path, 0o644); await expect(readOpenSessions(f.context)).rejects.toMatchObject({ code: 'UNSAFE_RUNTIME' });
  await chmod(path, 0o600); await clearOpenSessions(f.context);
  const external = join(f.root, 'external.json'); await writeFile(external, '[]'); await symlink(external, path);
  await expect(writeOpenSession(f.context, session)).rejects.toMatchObject({ code: 'UNSAFE_RUNTIME' });
  expect(await readFile(external, 'utf8')).toBe('[]');
});
it('opens and reuses a real CLI daemon through Orca without returning or logging the one-time token', async () => {
  const f = await setup(); vi.stubEnv('FAKE_ORCA_REDEEM', '1'); await f.cli(['init']);
  const taskId = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Orca' })).envelope.data.taskId;
  try {
    const first = await f.cli(['open'], { schemaVersion: 1, taskId });
    expect(first.exitCode, first.stdout + first.stderr).toBe(0);
    expect(first.envelope.data).toMatchObject({ schemaVersion: 1, taskId, browserPageId: 'page-1', port: expect.any(Number), reused: false });
    const second = await f.cli(['open'], { schemaVersion: 1, taskId }); expect(second.envelope.data).toEqual({ ...first.envelope.data, reused: true });
    const status = await f.cli(['status']); expect(status.envelope.data).toEqual({ schemaVersion: 1, running: true, port: first.envelope.data.port, tasks: [{ taskId, browserPageId: 'page-1', port: first.envelope.data.port, openedAt: expect.any(String), commentsOpen: 0 }] });
    const browser = JSON.parse(await readFile(f.log + '.state', 'utf8'));
    expect(browser.redemption).toEqual({ status: 303, replayStatus: 401 });
    const sessionRecords = await readFile(join(f.runtime, f.context.projectHash, 'open-sessions.json'), 'utf8');
    const serverLogs = await readFile(join(f.runtime, f.context.projectHash, 'logs/server.log'), 'utf8').catch(() => '');
    const artifacts = [first.stdout, first.stderr, second.stdout, second.stderr, status.stdout, await readFile(f.log, 'utf8'), await readFile(f.log + '.state', 'utf8'), sessionRecords, serverLogs].join('');
    expect(/\/open\?t=(?!REDACTED)[^\s"']+/.test(artifacts)).toBe(false);
    expect((await stat(f.log + '.state')).mode & 0o777).toBe(0o600);
    expect((await readFile(f.log, 'utf8')).includes(browser.cookie)).toBe(false);
  } finally { expect((await f.cli(['stop'])).exitCode).toBe(0); }
  expect(await f.calls()).toContainEqual(['tab', 'close', '--page', 'page-1', '--worktree', 'current', '--json']);
  expect((await f.cli(['status'])).envelope.data).toEqual({ schemaVersion: 1, running: false, port: null, tasks: [] });
});
it('drops sessions from an old server port and keeps lifecycle commands CLI-only on both transports', async () => {
  const f = await setup(); await f.cli(['init']); const taskId = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Scope' })).envelope.data.taskId;
  const runtime = await startServer(f.context); const origin = `http://127.0.0.1:${runtime.port}`;
  try {
    await writeOpenSession(f.context, { taskId, browserPageId: 'stale-page', port: runtime.port === 5100 ? 5101 : 5100, openedAt: '2026-10-23T00:00:00.000Z' });
    expect((await f.cli(['status'])).envelope.data.tasks).toEqual([]); expect(await readOpenSessions(f.context)).toEqual([]);
    const response = await fetch(origin + '/internal/open', { method: 'POST', headers: { authorization: `Bearer ${await runtimeToken(f.context)}`, 'content-type': 'application/json' }, body: JSON.stringify({ taskId }) });
    const redeemed = await fetch((await response.json() as { url: string }).url, { redirect: 'manual' }); const cookie = redeemed.headers.get('set-cookie')!.split(';')[0]!;
    const csrf = (await (await fetch(origin + '/session', { headers: { cookie } })).json() as { csrf: string }).csrf;
    for (const command of ['open', 'status', 'stop']) for (const browser of [true, false]) {
      const result = await fetch(origin + (browser ? '/commands' : '/internal/command'), { method: 'POST', headers: browser ? { cookie, origin, 'x-csrf-token': csrf } : { authorization: `Bearer ${await runtimeToken(f.context)}` }, body: JSON.stringify({ command, input: { schemaVersion: 1, taskId } }) });
      expect(await result.json()).toMatchObject({ ok: false, error: { code: 'UNKNOWN_COMMAND' } });
    }
    expect(await getRuntime(f.context)).not.toBeNull();
  } finally { await stopServer(f.context); }
});
it('stops the real server and clears sessions even when the Orca runtime disappears', async () => {
  const f = await setup(); await f.cli(['init']); const runtime = await startServer(f.context);
  await writeOpenSession(f.context, { taskId: randomUUID(), browserPageId: 'page-1', port: runtime.port, openedAt: '2026-10-23T00:00:00.000Z' });
  await writeFile(f.log + '.state', JSON.stringify({ url: `http://127.0.0.1:${runtime.port}/studio` }));
  vi.stubEnv('FAKE_ORCA_MODE', 'close-fails'); const stopped = await f.cli(['stop']);
  expect(stopped.envelope).toMatchObject({ ok: false, error: { code: 'ORCA_RUNTIME_UNAVAILABLE' } });
  expect(await getRuntime(f.context)).toBeNull(); expect(await readOpenSessions(f.context)).toEqual([]);
  expect(stopped.stdout + stopped.stderr).not.toContain('SECRET_FROM_ERROR');
});

it('never closes a recorded page after it navigates away from the project server', async () => {
  const f = await setup(); await f.cli(['init']); const runtime = await startServer(f.context);
  await writeOpenSession(f.context, { taskId: randomUUID(), browserPageId: 'unrelated-page', port: runtime.port, openedAt: '2026-10-23T00:00:00.000Z' });
  expect((await f.cli(['stop'])).exitCode).toBe(0);
  expect((await f.calls()).some(call => call[0] === 'tab' && call[1] === 'close' && !call.includes('--help'))).toBe(false);
  expect(await getRuntime(f.context)).toBeNull();
});

it('opens a nested local project in its enclosing current Orca worktree', async () => {
  const f = await setup('nested-project');
  await openInOrca({ url: 'http://127.0.0.1:5100/open?t=secret', worktree: f.project, port: 5100 });
  expect(await f.calls()).toContainEqual(['tab', 'create', '--url', 'about:blank', '--worktree', 'current', '--json']);
});

it.each(['create', 'reuse', 'timeout'])('never persists a real one-time credential in fake artifacts (%s)', async mode => {
  const f = await setup(mode); vi.stubEnv('FAKE_ORCA_REDEEM', '1'); await f.cli(['init']);
  const taskId = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Private fixture' })).envelope.data.taskId;
  const runtime = await startServer(f.context);
  try {
    if (mode === 'reuse') await writeFile(f.log + '.state', JSON.stringify({ url: `http://127.0.0.1:${runtime.port}/studio` }), { mode: 0o600 });
    const response = await internalRequest(f.context, '/internal/open', { taskId });
    const { url } = await response.json() as { url: string }; const token = new URL(url).searchParams.get('t')!;
    const outcome = await openInOrca({
      url, worktree: f.project, port: runtime.port,
      ...(mode === 'timeout' ? { timeoutMs: 100 } : {}),
    }).catch(error => ({ code: error.code, message: error.message }));
    expect(JSON.stringify(outcome).includes(token) || JSON.stringify(outcome).includes(url)).toBe(false);
    if (mode === 'timeout') expect(outcome).toMatchObject({ code: 'OPEN_TIMEOUT' });
    else expect(outcome).toEqual({ browserPageId: 'page-1', reused: mode === 'reuse' });
    const names = (await readdir(f.root)).filter(name => name.startsWith('orca.jsonl'));
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const contents = await readFile(join(f.root, name), 'utf8');
      expect(contents.includes(token) || contents.includes(url)).toBe(false);
    }
    expect((await stat(f.log + '.state')).mode & 0o777).toBe(0o600);
    if (mode !== 'timeout') expect(JSON.parse(await readFile(f.log + '.state', 'utf8')).redemption).toEqual({ status: 303, replayStatus: 401 });
  } finally { await stopServer(f.context); }
});

it('opens with blank creation and one explicit navigation despite duplicate create navigation', async () => {
  const f = await setup(); vi.stubEnv('FAKE_ORCA_REDEEM', '1'); await f.cli(['init']);
  const taskId = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Lazy browser' })).envelope.data.taskId;
  const runtime = await startServer(f.context);
  try {
    const response = await internalRequest(f.context, '/internal/open', { taskId });
    const { url } = await response.json() as { url: string };
    expect(await openInOrca({ url, worktree: f.project, port: runtime.port })).toEqual({ browserPageId: 'page-1', reused: false });
    const navigation = (await f.calls()).filter(call => call.includes('--url'));
    expect(navigation).toEqual([
      ['tab', 'create', '--url', 'about:blank', '--worktree', 'current', '--json'],
      ['goto', '--page', 'page-1', '--url', `http://127.0.0.1:${runtime.port}/open?t=REDACTED`, '--worktree', 'current', '--json'],
    ]);
    expect(JSON.parse(await readFile(f.log + '.state', 'utf8')).redemption).toEqual({ status: 303, replayStatus: 401 });
  } finally { await stopServer(f.context); }
});
it('does not retry a token-bearing navigation after Orca reports a navigation error', async () => {
  const f = await setup('goto-fails');
  await expect(openInOrca({ url: 'http://127.0.0.1:5100/open?t=secret', worktree: f.project, port: 5100, timeoutMs: 100 })).rejects.toMatchObject({ code: 'OPEN_FAILED' });
  expect((await f.calls()).filter(call => call[0] === 'goto' && !call.includes('--help'))).toHaveLength(1);
});


it.each([
  ['create', 'current'],
  ['nested-project', 'current'],
  ['wrong-current', 'path'],
] as const)('opens, reuses and closes Studio from an empty non-Git folder workspace (%s)', async (mode, selection) => {
  const f = await setup(mode); vi.stubEnv('FAKE_ORCA_CONTEXT_KIND', 'folder'); vi.stubEnv('FAKE_ORCA_REDEEM', '1');
  expect(await readdir(f.project)).toEqual([]);
  await f.cli(['init']);
  const taskId = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'From scratch' })).envelope.data.taskId;
  try {
    const first = await f.cli(['open'], { schemaVersion: 1, taskId });
    expect(first.exitCode, first.stdout + first.stderr).toBe(0);
    expect(first.envelope.data).toMatchObject({ schemaVersion: 1, taskId, browserPageId: 'page-1', port: expect.any(Number), reused: false });
    const second = await f.cli(['open'], { schemaVersion: 1, taskId });
    expect(second.exitCode, second.stdout + second.stderr).toBe(0);
    expect(second.envelope.data).toEqual({ ...first.envelope.data, reused: true });
    expect((await f.cli(['status'])).envelope.data).toMatchObject({ running: true, tasks: [{ taskId, browserPageId: 'page-1', port: first.envelope.data.port }] });
    expect(JSON.parse(await readFile(f.log + '.state', 'utf8')).redemption).toEqual({ status: 303, replayStatus: 401 });
    const artifacts = [first.stdout, first.stderr, second.stdout, second.stderr, await readFile(f.log, 'utf8'), await readFile(join(f.runtime, f.context.projectHash, 'open-sessions.json'), 'utf8')].join('');
    expect(artifacts).not.toMatch(/\/open\?t=(?!REDACTED)[^\s"']+/);
  } finally { expect((await f.cli(['stop'])).exitCode).toBe(0); }
  const selector = selection === 'path' ? `path:${f.project}` : 'current';
  const calls = await f.calls();
  expect(calls).toContainEqual(['tab', 'create', '--url', 'about:blank', '--worktree', selector, '--json']);
  expect(calls).toContainEqual(['tab', 'close', '--page', 'page-1', '--worktree', selector, '--json']);
  expect(calls.filter(call => call[0] === 'tab' && call[1] === 'create')).toHaveLength(1);
  expect(calls.filter(call => call[0] === 'worktree').every(call => call[1] === 'show')).toBe(true);
  expect(calls.some(call => call[0] === 'repo')).toBe(false);
  await expect(stat(join(f.project, '.git'))).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(stat(join(f.project, 'package.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await f.cli(['status'])).envelope.data).toEqual({ schemaVersion: 1, running: false, port: null, tasks: [] });
});

it.each(['current-fails', 'list-current-fails'])('falls back to an explicit folder path when current is unusable (%s)', async mode => {
  const f = await setup(mode); vi.stubEnv('FAKE_ORCA_CONTEXT_KIND', 'folder');
  expect(await openInOrca({ url: 'http://127.0.0.1:5100/open?t=secret', worktree: f.project, port: 5100 })).toEqual({ browserPageId: 'page-1', reused: false });
  expect(await f.calls()).toContainEqual(['goto', '--page', 'page-1', '--url', 'http://127.0.0.1:5100/open?t=REDACTED', '--worktree', `path:${f.project}`, '--json']);
  expect(await readdir(f.project)).toEqual([]);
});

it.each(['remote', 'unrelated-project'])('rejects a %s folder workspace before passing a real one-time credential to navigation', async mode => {
  const f = await setup(mode); vi.stubEnv('FAKE_ORCA_CONTEXT_KIND', 'folder'); await f.cli(['init']);
  const taskId = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Local only' })).envelope.data.taskId;
  const runtime = await startServer(f.context);
  try {
    const response = await internalRequest(f.context, '/internal/open', { taskId });
    const { url } = await response.json() as { url: string }; const token = new URL(url).searchParams.get('t')!;
    const error = await openInOrca({ url, worktree: f.project, port: runtime.port }).catch(error => error);
    expect(error).toMatchObject({ code: 'OPEN_FAILED' });
    expect((await f.calls()).flat()).not.toContain('--url');
    const artifacts = JSON.stringify(error) + String(error) + await readFile(f.log, 'utf8');
    expect(artifacts.includes(token) || artifacts.includes(url)).toBe(false);
    // A rejected host must leave the credential unredeemed.
    expect((await fetch(url, { redirect: 'manual' })).status).toBe(303);
  } finally { await stopServer(f.context); }
});
