import { openProject } from '@designcanvas/core';
import { randomUUID } from 'node:crypto';
import { mkdir, symlink } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import { getRuntime } from '../../server/src/index.js';
import { document } from '../../core/test/transaction-fixture.js';
import { fixture } from './cli-fixture.js';

afterEach(() => vi.unstubAllEnvs());

it.each(['codex', 'claude'])('opens %s Studio through the local service without invoking Orca or emitting a credential', async browser => {
  vi.stubEnv('ORCA_CLI_COMMAND', '/nonexistent/orca');
  const f = await fixture();
  expect((await f.cli(['init'])).exitCode).toBe(0);
  const taskId = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Host handoff' })).envelope.data.taskId;
  const variant = await f.cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 0, artboards: [document()] });
  expect(variant.exitCode, variant.stdout + variant.stderr).toBe(0);
  const threadId = randomUUID();
  vi.stubEnv('DESIGNCANVAS_SKILL_ENTRY', '1');
  vi.stubEnv('CODEX_THREAD_ID', threadId);
  const input = { schemaVersion: 1, taskId, browser };
  try {
    const ready = await f.cli(['open', '--task', taskId], input);
    expect(ready.exitCode, ready.stderr).toBe(0);
    expect(ready.envelope.data).toMatchObject({ taskId, browser, opened: false, port: expect.any(Number), projectHash: expect.any(String), taskName: 'Host handoff' });
    const origin = `http://127.0.0.1:${ready.envelope.data.port}`;
    const page = await fetch(origin + '/connect');
    const connectionCookie = page.headers.get('set-cookie')!.split(';')[0]!;
    const connectionId = (await page.text()).match(/<code id="connection-id">([0-9a-f-]+)<\/code>/)![1]!;
    const browserPageId = 'current-tab';
    const opening = f.cli(['open'], { ...input, connectionId, browserPageId });
    const deadline = Date.now() + 4000;
    let redeemed: Response;
    do {
      redeemed = await fetch(origin + '/connect/redeem', { method: 'POST', headers: { cookie: connectionCookie, origin, 'content-type': 'application/json' }, body: JSON.stringify({ connectionId }) });
      if (redeemed.status === 202) await delay(50);
    } while (redeemed.status === 202 && Date.now() < deadline);
    expect(redeemed.status).toBe(200);
    expect(await redeemed.json()).toEqual({ taskId });
    const cookie = redeemed.headers.getSetCookie().find(value => value.startsWith('dc-session-'))!.split(';')[0]!;
    const saved = await f.cli(['snapshot', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 1, designScope: 'canvas', name: 'Host handoff' });
    expect(saved.exitCode, saved.stdout + saved.stderr).toBe(0);
    expect((await fetch(origin + '/studio', { headers: { cookie } })).status).toBe(200);
    expect((await fetch(origin + '/session', { headers: { cookie } })).status).toBe(200);
    const opened = await opening;
    expect(opened.exitCode, opened.stderr).toBe(0);
    expect(opened.envelope.data).toMatchObject({
      taskId, browser, opened: true, browserPageId, taskName: 'Host handoff',
      designVersion: { label: 'v1.0.0', snapshotId: saved.envelope.data.id },
    });
    const status = await f.cli(['status']);
    expect(status.envelope.data.tasks).toEqual([expect.objectContaining({ taskId, browser, browserPageId })]);
    const output = [ready.stdout, ready.stderr, opened.stdout, opened.stderr, status.stdout].join('');
    expect(output).not.toMatch(/https?:|\?t=/);
    for (const privateValue of [connectionId, cookie, connectionCookie, threadId]) expect(output).not.toContain(privateValue);
  } finally {
    const stopped = await f.cli(['stop']);
    expect(stopped.exitCode, stopped.stderr).toBe(0);
  }
}, process.env.CI ? 60_000 : 15_000);

it('leaves Studio stopped when bare CLI has neither an active Orca session nor a browser handoff', async () => {
  for (const key of ['ORCA_CLI_COMMAND', 'ORCA_WORKTREE_ID', 'ORCA_TERMINAL_HANDLE']) vi.stubEnv(key, undefined);
  const f = await fixture();
  expect((await f.cli(['init'])).exitCode).toBe(0);
  const taskId = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'No host' })).envelope.data.taskId;
  try {
    const opening = await f.cli(['open', '--task', taskId]);
    expect(opening.envelope).toMatchObject({ ok: false, error: { code: 'BROWSER_HOST_UNAVAILABLE' } });
    expect(await getRuntime(openProject(f.project, { runtimeRoot: f.runtime }))).toBeNull();
  } finally {
    await f.cli(['stop']);
  }
});

it('discovers a registered local Orca workspace from a standalone shell through PATH', async () => {
  for (const key of ['ORCA_CLI_COMMAND', 'ORCA_WORKTREE_ID', 'ORCA_TERMINAL_HANDLE', 'DESIGNCANVAS_SKILL_ENTRY', 'CI', 'CONTINUOUS_INTEGRATION', 'GITHUB_ACTIONS', 'BUILD_NUMBER', 'TF_BUILD', 'BUILDKITE', 'JENKINS_URL', 'CODEX_CI', 'SSH_CLIENT', 'SSH_CONNECTION', 'SSH_TTY']) vi.stubEnv(key, undefined);
  const f = await fixture();
  const bin = join(f.root, 'path');
  await mkdir(bin);
  await symlink(resolve('packages/cli/test/fixtures/fake-orca.mjs'), join(bin, 'orca'));
  vi.stubEnv('PATH', bin + delimiter + process.env.PATH);
  vi.stubEnv('FAKE_ORCA_LOG', join(f.root, 'orca.jsonl'));
  vi.stubEnv('FAKE_ORCA_PROJECT', f.project);
  vi.stubEnv('FAKE_ORCA_REDEEM', '1');
  expect((await f.cli(['init'])).exitCode).toBe(0);
  const taskId = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Standalone local workspace' })).envelope.data.taskId;
  try {
    vi.stubEnv('CI', 'true');
    const unattended = await f.cli(['open', '--task', taskId]);
    expect(unattended.envelope).toMatchObject({ ok: false, error: { code: 'BROWSER_HOST_UNAVAILABLE' } });
    expect(await getRuntime(openProject(f.project, { runtimeRoot: f.runtime }))).toBeNull();
    vi.stubEnv('CI', undefined);
    vi.stubEnv('FAKE_ORCA_MODE', 'remote');
    const remote = await f.cli(['open', '--task', taskId]);
    expect(remote.envelope).toMatchObject({ ok: false, error: { code: 'BROWSER_HOST_UNAVAILABLE' } });
    expect(await getRuntime(openProject(f.project, { runtimeRoot: f.runtime }))).toBeNull();
    vi.stubEnv('FAKE_ORCA_MODE', 'create');
    const opening = await f.cli(['open', '--task', taskId]);
    expect(opening.exitCode, opening.stderr).toBe(0);
    expect(opening.envelope.data).toMatchObject({ taskId, browserPageId: 'page-1' });
  } finally {
    await f.cli(['stop']);
  }
});
