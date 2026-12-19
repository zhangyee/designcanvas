import { readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createTask, initializeProject } from '@designcanvas/core';
import { parseArguments } from '../src/io.js';
import { fixture } from './cli-fixture.js';

const firstId = '61dc2985-1bd9-4c50-8ec4-c0d4c5b97213';
const secondId = '61dc2985-2bd9-4c50-8ec4-c0d4c5b97213';
vi.setConfig({ testTimeout: 30_000 });
afterEach(() => vi.unstubAllEnvs());

it('accepts canonical UUID prefixes only for open CLI arguments, with interleaved flags', () => {
  for (let length = 8; length < 36; length++) {
    const prefix = firstId.slice(0, length).toUpperCase();
    for (const args of [['open', prefix, '--json'], ['--task', prefix, 'open'], ['open', '--project', '/tmp/example project', prefix]]) {
      expect(parseArguments(args)).toMatchObject({ command: 'open', taskId: prefix });
    }
    expect(() => parseArguments(['task', 'show', '--task', prefix])).toThrow(expect.objectContaining({ code: 'INVALID_ARGUMENTS' }));
  }
  for (const prefix of ['61dc298', '61dc29851', '61dc2985_1', '61dc2985-1gd', '61dc2985-1bd94', firstId + 'a']) {
    for (const args of [['open', prefix], ['open', '--task', prefix]]) {
      expect(() => parseArguments(args)).toThrow(expect.objectContaining({ code: 'INVALID_ARGUMENTS' }));
    }
  }
});

async function setup(ids = [firstId]) {
  const f = await fixture();
  const project = await initializeProject(f.project, { runtimeRoot: f.runtime });
  // Install valid persisted identities in isolated test data to force a real prefix collision.
  for (const [index, id] of ids.entries()) {
    const task = await createTask(project, { name: `Short task ${index + 1}` });
    const path = join(f.project, '.designcanvas/tasks', task.taskId);
    await writeFile(join(path, 'task.json'), JSON.stringify({ ...task, taskId: id }));
    await rename(path, join(f.project, '.designcanvas/tasks', id));
  }
  vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs'));
  vi.stubEnv('FAKE_ORCA_PROJECT', f.project);
  vi.stubEnv('FAKE_ORCA_LOG', join(f.root, 'orca.jsonl'));
  vi.stubEnv('FAKE_ORCA_MODE', 'create');
  vi.stubEnv('FAKE_ORCA_REDEEM', '1');
  return f;
}

it('opens the copied human list ID in positional and flag forms with strict stdin/file agreement', async () => {
  const f = await setup();
  const manifest = join(f.project, '.designcanvas/tasks', firstId, 'task.json');
  const before = await readFile(manifest, 'utf8');
  const listed = await f.cli(['task', 'list'], undefined, false, false);
  expect(listed.exitCode).toBe(0);
  const copied = listed.stdout.trim().split('\n')[1]!.trim().split(/\s+/)[0]!;
  expect(copied).toBe('61dc2985');
  try {
    for (const [args, input, file] of [
      [['open', copied, '--project', f.project], undefined, false],
      [['open', '--task', copied], undefined, false],
      [['open', copied.toUpperCase()], { schemaVersion: 1, taskId: firstId }, false],
      [['open', '--task', copied], { schemaVersion: 1, taskId: firstId }, true],
      [['open', copied, '--task', firstId], undefined, false],
      [['--task', copied.toUpperCase(), 'open', firstId], undefined, false],
      [['open', firstId.slice(0, 35)], undefined, false],
    ] as const) {
      const result = await f.cli([...args], input, file);
      expect(result.exitCode, result.stdout + result.stderr).toBe(0);
      expect(result.envelope).toMatchObject({ schemaVersion: 1, ok: true, data: { taskId: firstId, browserPageId: 'page-1' } });
      expect(result.stdout.trim().split('\n')).toHaveLength(1);
      expect(result.stderr).toBe('');
      expect(result.stdout).not.toMatch(/https?:|[?&]t=/);
    }
    const human = await f.cli(['open', copied], undefined, false, false);
    expect(human.exitCode, human.stderr).toBe(0);
    expect(human.stdout).toBe('Opened «Short task 1» · Unversioned in Orca.\n');
    const state = JSON.parse(await readFile(join(f.root, 'orca.jsonl.state'), 'utf8'));
    expect(new URL(state.url).searchParams.get('taskId')).toBe(firstId);
    expect(await readFile(manifest, 'utf8')).toBe(before);
    expect((await f.cli(['task', 'list'])).envelope.data[0].taskId).toBe(firstId);
  } finally { expect((await f.cli(['stop'])).exitCode).toBe(0); }
});

it('lengthens colliding list IDs and opens each unique longer prefix without guessing', async () => {
  const f = await setup([firstId, secondId]);
  const listed = await f.cli(['task', 'list'], undefined, false, false);
  const ids = listed.stdout.trim().split('\n').slice(1).map(row => row.trim().split(/\s+/)[0]!);
  expect(ids).toEqual(['61dc2985-1', '61dc2985-2']);
  try {
    for (const [index, id] of ids.entries()) {
      const result = await f.cli(index ? ['open', '--task', id] : ['open', id]);
      expect(result.exitCode, result.stdout + result.stderr).toBe(0);
      expect(result.envelope.data.taskId).toBe(index ? secondId : firstId);
    }
  } finally { expect((await f.cli(['stop'])).exitCode).toBe(0); }
});

it('rejects ambiguous, unknown and conflicting selectors and strict input before runtime or Orca effects', async () => {
  const f = await setup([firstId, secondId]);
  const runtimeBefore = await readdir(f.runtime, { recursive: true });
  const manifestBefore = await Promise.all([firstId, secondId].map(id => readFile(join(f.project, '.designcanvas/tasks', id, 'task.json'), 'utf8')));
  for (const [args, input, code] of [
    [['open', '61dc2985'], undefined, 'TASK_ID_AMBIGUOUS'],
    [['open', '--task', '61dc2985-'], undefined, 'TASK_ID_AMBIGUOUS'],
    [['open', firstId, '--task', '61dc2985'], undefined, 'TASK_ID_AMBIGUOUS'],
    [['open', '00000000'], undefined, 'TASK_NOT_FOUND'],
    [['open', '--task', '00000000'], undefined, 'TASK_NOT_FOUND'],
    [['open', '61dc2985-1', '--task', '61dc2985-2'], undefined, 'INVALID_ARGUMENTS'],
    [['open', firstId, '--task', '61dc2985-2'], undefined, 'INVALID_ARGUMENTS'],
    [['open', '61dc2985-1'], { schemaVersion: 1, taskId: secondId }, 'INVALID_INPUT'],
    [['open', '61dc2985-1'], { schemaVersion: 1, taskId: '61dc2985-1' }, 'INVALID_INPUT'],
    [['open'], { schemaVersion: 1, taskId: '61dc2985-1' }, 'INVALID_INPUT'],
    [['open', '61dc2985-1'], { schemaVersion: 1, extra: true }, 'INVALID_INPUT'],
    [['open', '61dc2985-1'], { schemaVersion: 2 }, 'SCHEMA_TOO_NEW'],
    [['open', '61dc2985-1'], null, 'INVALID_INPUT'],
    [['open', '61dc2985-1', 'extra'], undefined, 'INVALID_ARGUMENTS'],
    [['open', '--task', '61dc2985-1', '--task', '61dc2985-1'], undefined, 'INVALID_ARGUMENTS'],
    [['task', 'show', '--task', '61dc2985-1'], undefined, 'INVALID_ARGUMENTS'],
  ] as const) {
    const result = await f.cli([...args], input);
    expect(result.exitCode, JSON.stringify(args)).toBe(1);
    expect(result.envelope).toMatchObject({ schemaVersion: 1, ok: false, error: { code, retryable: false } });
    expect(result.stdout.trim().split('\n')).toHaveLength(1);
    expect(result.stdout + result.stderr).not.toMatch(/https?:|[?&]t=|Choose a task|\n\s+at /);
    if (code === 'TASK_ID_AMBIGUOUS') expect(result.envelope.error.message).toMatch(/longer.*UUID/i);
    if (code === 'TASK_NOT_FOUND') expect(result.envelope.error.message).toMatch(/task list/);
  }
  const human = await f.cli(['open', '61dc2985'], undefined, false, false);
  expect(human.exitCode).toBe(1); expect(human.stdout).toBe(''); expect(human.stderr).toMatch(/TASK_ID_AMBIGUOUS.*longer.*UUID/i);
  expect(await readdir(f.runtime, { recursive: true })).toEqual(runtimeBefore);
  expect(await Promise.all([firstId, secondId].map(id => readFile(join(f.project, '.designcanvas/tasks', id, 'task.json'), 'utf8')))).toEqual(manifestBefore);
  await expect(readFile(join(f.root, 'orca.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' });
});
