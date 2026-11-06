import { spawn } from 'node:child_process';
import { mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { fixture } from './cli-fixture.js';
import { execute } from '../src/server-client.js';
import { service } from '../../server/test/fixture.js';

it('prepares a fresh project through the CLI without installing skills or changing user files', async () => {
  const { project, runtime, cli } = await fixture();
  for (const name of ['AGENTS.md', 'design.md', 'package.json', 'package-lock.json', 'app.ts']) await writeFile(join(project, name), `user ${name}`);
  const result = await cli(['project', 'ensure'], { schemaVersion: 1 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(result.stderr).toBe('');
  expect(result.envelope.data).toEqual({ root: await realpath(project), dataRoot: join(await realpath(project), '.designcanvas'), projectHash: expect.stringMatching(/^[a-f0-9]{64}$/), runtimeRoot: runtime });
  const bytes = await readFile(join(project, '.designcanvas/project.json'));
  expect((await cli(['project', 'ensure'], { schemaVersion: 1 })).envelope).toEqual(result.envelope);
  expect(await readFile(join(project, '.designcanvas/project.json'))).toEqual(bytes);
  for (const name of ['AGENTS.md', 'design.md', 'package.json', 'package-lock.json', 'app.ts']) expect(await readFile(join(project, name), 'utf8')).toBe(`user ${name}`);
  for (const name of ['.agents', '.claude']) await expect(stat(join(project, name))).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await readdir(join(project, '.designcanvas'))).sort()).toEqual(['project.json', 'tasks', 'trash']);
  expect((await readdir(project)).sort()).toEqual(['.designcanvas', 'AGENTS.md', 'app.ts', 'design.md', 'package-lock.json', 'package.json']);
  expect((await cli(['task', 'list'], { schemaVersion: 1 })).envelope).toMatchObject({ ok: true, data: [] });
});

it('validates project ensure input before creating metadata', async () => {
  const { project, cli } = await fixture();
  for (const [input, code] of [[{ schemaVersion: 2 }, 'SCHEMA_TOO_NEW'], [{ schemaVersion: 1, install: true }, 'INVALID_INPUT']] as const) {
    const result = await cli(['project', 'ensure'], input);
    expect(result.envelope).toMatchObject({ ok: false, error: { code } });
    await expect(stat(join(project, '.designcanvas'))).rejects.toMatchObject({ code: 'ENOENT' });
  }
});

it('checks the live identity then prepares the project locally without submitting a command', async () => {
  const s = await service();
  vi.stubEnv('DESIGNCANVAS_RUNTIME_ROOT', s.project.runtimeRoot);
  const requests = vi.spyOn(globalThis, 'fetch'); // Real requests remain enabled.
  try {
    expect(await execute('project ensure', { schemaVersion: 1 }, s.project.root)).toMatchObject({ root: s.project.root, projectHash: s.project.projectHash });
    expect(requests.mock.calls.some(([url]) => String(url).endsWith('/health'))).toBe(true);
    expect(requests.mock.calls.some(([url]) => String(url).includes('/internal/command'))).toBe(false);
  } finally { requests.mockRestore(); vi.unstubAllEnvs(); }
});

it.each(['writing', 'published'])('recovers project preparation killed while metadata is %s', async phase => {
  const { project, runtime, cli } = await fixture();
  const killed = await new Promise<{ code: number | null; signal: string | null }>((done, reject) => {
    const child = spawn(process.execPath, ['--import', resolve('packages/cli/test/fixtures/project-crash.mjs'), resolve('packages/cli/dist/bin.js'), 'project', 'ensure', '--json'], { cwd: project, env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: runtime, PROJECT_TEST_CRASH: phase }, stdio: 'ignore' });
    child.on('error', reject); child.on('exit', (code, signal) => done({ code, signal }));
  });
  expect(killed.signal).toBe('SIGKILL');
  if (phase === 'writing') await expect(stat(join(project, '.designcanvas/project.json'))).rejects.toMatchObject({ code: 'ENOENT' });
  const result = await cli(['project', 'ensure'], { schemaVersion: 1 });
  expect(result.exitCode, result.stderr).toBe(0);
  expect(JSON.parse(await readFile(join(project, '.designcanvas/project.json'), 'utf8'))).toMatchObject({ schemaVersion: 1, root: await realpath(project) });
});


it('preserves existing user skills and Claude aliases during preparation', async () => {
  const { project, cli } = await fixture();
  for (const path of ['.agents/skills/user/SKILL.md', '.claude/skills/design/SKILL.md']) {
    await mkdir(join(project, path, '..'), { recursive: true });
    await writeFile(join(project, path), `keep ${path}`);
  }
  expect((await cli(['project', 'ensure'])).exitCode).toBe(0);
  for (const path of ['.agents/skills/user/SKILL.md', '.claude/skills/design/SKILL.md']) expect(await readFile(join(project, path), 'utf8')).toBe(`keep ${path}`);
  expect(await readdir(join(project, '.agents/skills'))).toEqual(['user']);
  expect(await readdir(join(project, '.claude/skills'))).toEqual(['design']);
});
