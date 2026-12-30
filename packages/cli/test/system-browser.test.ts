import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { service } from '../../server/test/fixture.js';
import { serverCommands } from '../src/commands/server.js';
import { readOpenSessions } from '../src/hosts/open-sessions.js';
import * as system from '../src/hosts/system.js';
import * as client from '../src/server-client.js';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

function localSkill() {
  for (const name of ['ORCA_CLI_COMMAND', 'ORCA_WORKTREE_ID', 'ORCA_TERMINAL_HANDLE', 'CI', 'CONTINUOUS_INTEGRATION', 'GITHUB_ACTIONS', 'BUILD_NUMBER', 'TF_BUILD', 'BUILDKITE', 'JENKINS_URL', 'CODEX_CI', 'SSH_CLIENT', 'SSH_CONNECTION', 'SSH_TTY']) vi.stubEnv(name, undefined);
  vi.stubEnv('DESIGNCANVAS_SKILL_ENTRY', '1');
}

it('opens a local Skill task in the default browser and records only the confirmed session', async () => {
  localSkill();
  const s = await service();
  vi.spyOn(client, 'ensureServer').mockResolvedValue(s.runtime);
  const launch = vi.spyOn(system, 'openInSystemBrowser').mockImplementation(async (url, port) => {
    expect(port).toBe(s.runtime.port);
    const redirect = await fetch(url, { redirect: 'manual' });
    expect(redirect.headers.get('location')).toBe('/studio?taskId=' + s.taskId);
    expect(await readOpenSessions(s.project)).toEqual([]);
    const cookie = redirect.headers.get('set-cookie')!.split(';')[0]!;
    expect((await fetch(s.origin + '/session?taskId=' + s.taskId, { headers: { cookie } })).ok).toBe(true);
  });
  const result = await serverCommands.open!.execute(s.project, { schemaVersion: 1, taskId: s.taskId });
  expect(launch).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({ opened: true, taskId: s.taskId, browser: 'system', projectHash: s.project.projectHash });
  const sessions = await readOpenSessions(s.project);
  expect(sessions).toEqual([{ taskId: s.taskId, browser: 'system', openedAt: expect.any(String), port: s.runtime.port }]);
  expect(JSON.stringify([result, sessions])).not.toMatch(/http:|\?t=|connectionId|browserPageId/);
});

it('does not record failed launches or accept caller-supplied connection metadata', async () => {
  localSkill();
  const s = await service();
  vi.stubEnv('ORCA_WORKTREE_ID', 'local');
  vi.spyOn(client, 'ensureServer').mockResolvedValue(s.runtime);
  const launch = vi.spyOn(system, 'openInSystemBrowser').mockRejectedValue(new Error('Launch rejected'));
  const input = { schemaVersion: 1, taskId: s.taskId, browser: 'system' };
  await expect(serverCommands.open!.execute(s.project, { ...input, connectionId: randomUUID() })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(serverCommands.open!.execute(s.project, input)).rejects.toThrow('Launch rejected');
  expect(launch).toHaveBeenCalledTimes(1);
  expect(await readOpenSessions(s.project)).toEqual([]);
});

it.each(['SSH_CONNECTION', 'CI'])('avoids local browser effects under %s', async key => {
  localSkill();
  const s = await service();
  vi.stubEnv(key, '1');
  const start = vi.spyOn(client, 'ensureServer').mockResolvedValue(s.runtime);
  const launch = vi.spyOn(system, 'openInSystemBrowser').mockResolvedValue();
  for (const browser of [undefined, 'system']) {
    await expect(serverCommands.open!.execute(s.project, { schemaVersion: 1, taskId: s.taskId, browser })).rejects.toMatchObject({ code: 'BROWSER_HOST_UNAVAILABLE' });
  }
  expect(start).not.toHaveBeenCalled();
  expect(launch).not.toHaveBeenCalled();
});

it('rejects launch URLs outside the exact loopback token endpoint', async () => {
  for (const url of ['https://example.invalid/', 'http://127.0.0.1:8100/open?t=' + 'A'.repeat(43), 'http://127.0.0.1:8000/open?t=invalid&next=other']) {
    await expect(system.openInSystemBrowser(url, 8000)).rejects.toMatchObject({ code: 'OPEN_FAILED' });
  }
});
