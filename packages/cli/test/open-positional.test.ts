import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createTask, initializeProject } from '@designcanvas/core';
import { parseArguments, withTaskArgument } from '../src/io.js';
import { fixture } from './cli-fixture.js';

const taskId = '61dc2985-89d9-4c50-8ec4-c0d4c5b97213';
const otherId = 'b497f254-bc93-48fe-b89b-c1e705af82f8';
vi.setConfig({ testTimeout: 30_000 });
afterEach(() => vi.unstubAllEnvs());

it.each([
  ['open', taskId],
  ['--json', 'open', taskId],
  ['open', '--project', '/tmp/example project', taskId, '--json'],
  ['open', taskId, '--project', '/tmp/example project', '--json'],
  ['--task', taskId, 'open', taskId],
  ['open', taskId, '--task', taskId],
].map(args => ({ args })))('resolves a full UUID after open with interleaved flags: $args', ({ args }) => {
  expect(parseArguments(args)).toEqual({
    command: 'open', taskId, json: args.includes('--json'),
    projectRoot: args.includes('--project') ? '/tmp/example project' : process.cwd(),
  });
});

it.each([
  ['open', '61dc298'],
  ['open', 'Checkout'],
  ['open', ''],
  ['open', `${taskId}extra`],
  ['open', taskId, taskId],
  ['open', taskId, otherId],
  ['open', taskId, 'extra'],
  ['open', taskId, '--task', otherId],
  ['open', '--task', otherId, taskId],
].map(args => ({ args })))('rejects malformed, extra or conflicting open arguments with usage: $args', ({ args }) => {
  expect(() => parseArguments(args)).toThrow(expect.objectContaining({ code: 'INVALID_ARGUMENTS', message: expect.stringMatching(/open.*UUID/i) }));
});

it('preserves bare open, strict task/input agreement and other command parsing', () => {
  expect(parseArguments(['open'])).toEqual({ command: 'open', json: false, projectRoot: process.cwd() });
  expect(parseArguments(['open', taskId, '--input', '-']).input).toBe('-');
  expect(withTaskArgument({ schemaVersion: 1, taskId }, parseArguments(['open', taskId]).taskId)).toEqual({ schemaVersion: 1, taskId });
  expect(() => withTaskArgument({ schemaVersion: 1, taskId: otherId }, parseArguments(['open', taskId]).taskId)).toThrow(expect.objectContaining({ code: 'INVALID_INPUT' }));
  for (const args of [['task', 'show', taskId], ['view', taskId], ['comments', 'list', taskId], [taskId, 'open']]) {
    expect(parseArguments(args)).toEqual({ command: args.join(' '), json: false, projectRoot: process.cwd() });
  }
  expect(() => parseArguments(['open', taskId, '--task', taskId, '--task', taskId])).toThrow(expect.objectContaining({ code: 'INVALID_ARGUMENTS' }));
});

async function setup() {
  const f = await fixture();
  const context = await initializeProject(f.project, { runtimeRoot: f.runtime });
  const task = await createTask(context, { name: 'Positional open' });
  await createTask(context, { name: 'Never implicitly selected' });
  const log = join(f.root, 'orca.jsonl');
  vi.stubEnv('ORCA_CLI_COMMAND', resolve('packages/cli/test/fixtures/fake-orca.mjs'));
  vi.stubEnv('FAKE_ORCA_PROJECT', context.root);
  vi.stubEnv('FAKE_ORCA_LOG', log);
  vi.stubEnv('FAKE_ORCA_MODE', 'create');
  vi.stubEnv('FAKE_ORCA_REDEEM', '1');
  return { ...f, context, task, log };
}

it('opens the same real compiled CLI task through positional, flag and explicit JSON input paths', async () => {
  const f = await setup(); const id = f.task.taskId;
  const manifestPath = join(f.project, '.designcanvas/tasks', id, 'task.json');
  const manifestBefore = await readFile(manifestPath, 'utf8');
  try {
    const flagged = await f.cli(['open', '--task', id]);
    expect(flagged.exitCode, flagged.stdout + flagged.stderr).toBe(0);
    expect(flagged.envelope.data).toMatchObject({ schemaVersion: 1, taskId: id, browserPageId: 'page-1', port: expect.any(Number), reused: false });
    for (const [args, input, file] of [
      [['--json', 'open', '--project', f.project, id], undefined, false],
      [['open', id, '--task', id], undefined, false],
      [['open', '--task', id, id], { schemaVersion: 1, taskId: id }, false],
      [['open', id], { schemaVersion: 1, taskId: id }, true],
    ] as const) {
      // The first case supplies --json itself, so do not add the fixture's flag.
      const opened = await f.cli([...args], input, file, !args.includes('--json'));
      expect(opened.exitCode, opened.stdout + opened.stderr).toBe(0);
      expect(opened.envelope.data).toEqual({ ...flagged.envelope.data, reused: true });
      expect(opened.stdout.trim().split('\n')).toHaveLength(1);
      expect(opened.stderr).toBe('');
      expect(opened.stdout).not.toMatch(/https?:|[?&]t=/);
    }
    const human = await f.cli(['open', id, '--project', f.project], undefined, false, false);
    expect(human.exitCode, human.stderr).toBe(0);
    expect(human.stdout).toBe('Opened «Positional open» · Unversioned in Orca.\n');
    expect(human.stderr).toBe('');
    const state = JSON.parse(await readFile(f.log + '.state', 'utf8'));
    const studio = new URL(state.url);
    expect(studio.pathname).toBe('/studio'); expect(studio.searchParams.get('taskId')).toBe(id);
    expect(state.redemption).toEqual({ status: 303, replayStatus: 401 });
    expect((await f.cli(['status'])).envelope.data.tasks).toEqual([{ taskId: id, browserPageId: 'page-1', port: flagged.envelope.data.port, openedAt: expect.any(String), commentsOpen: 0 }]);
    expect(await readFile(manifestPath, 'utf8')).toBe(manifestBefore);
  } finally { expect((await f.cli(['stop'])).exitCode).toBe(0); }
});

it('rejects compiled CLI ambiguity and strict input failures before runtime or Orca effects', async () => {
  const f = await setup(); const id = f.task.taskId;
  const runtimeBefore = await readdir(f.runtime, { recursive: true });
  for (const [args, input, code] of [
    [['open', id.slice(0, 7)], undefined, 'INVALID_ARGUMENTS'],
    [['open', 'Checkout'], undefined, 'INVALID_ARGUMENTS'],
    [['open', id, id], undefined, 'INVALID_ARGUMENTS'],
    [['open', id, 'extra'], undefined, 'INVALID_ARGUMENTS'],
    [['open', id, '--task', randomUUID()], undefined, 'INVALID_ARGUMENTS'],
    [['open', '--task', randomUUID(), id], undefined, 'INVALID_ARGUMENTS'],
    [['open', id, '--task', id, '--task', id], undefined, 'INVALID_ARGUMENTS'],
    [['open', 'bad', '--input', join(f.root, 'missing.json')], undefined, 'INVALID_ARGUMENTS'],
    [['open', id, '--bogus'], undefined, 'INVALID_ARGUMENTS'],
    [['open', id], { schemaVersion: 1, taskId: randomUUID() }, 'INVALID_INPUT'],
    [['open', id], { schemaVersion: 1, extra: true }, 'INVALID_INPUT'],
    [['open', id], { schemaVersion: 2 }, 'SCHEMA_TOO_NEW'],
    [['open', id], null, 'INVALID_INPUT'],
  ] as const) {
    const result = await f.cli([...args], input);
    expect(result.exitCode, JSON.stringify(args)).toBe(1);
    expect(result.envelope).toMatchObject({ schemaVersion: 1, ok: false, error: { code, retryable: false } });
    expect(result.stdout.trim().split('\n')).toHaveLength(1);
    expect(result.stderr).not.toBe('');
    expect(result.stdout + result.stderr).not.toMatch(/https?:|[?&]t=|Choose a task|\n\s+at /);
  }
  expect(await readdir(f.runtime, { recursive: true })).toEqual(runtimeBefore);
  for (const args of [['task', 'show', id], ['view', id], ['comments', 'list', id], [id, 'open']]) {
    const result = await f.cli(args);
    expect(result.exitCode).toBe(1);
    expect(result.envelope).toMatchObject({ ok: false, error: { code: 'UNKNOWN_COMMAND' } });
  }
  await expect(readFile(f.log)).rejects.toMatchObject({ code: 'ENOENT' });
});
