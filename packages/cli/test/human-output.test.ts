import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
vi.setConfig({ testTimeout: process.env.CI ? 90_000 : 30_000 });
import { createTask, initializeProject } from '@designcanvas/core';
import { document } from '../../core/test/transaction-fixture.js';
import { fixture } from './cli-fixture.js';

async function setup(names: string[]) {
  const s = await fixture(false, { fakeOrca: true });
  const project = await initializeProject(s.project, { runtimeRoot: s.runtime });
  const tasks = [];
  for (const name of names) tasks.push(await createTask(project, { name }));
  const runtimeBefore = await readdir(s.runtime, { recursive: true });
  return { ...s, tasks, runtimeBefore };
}
async function terminal(s: Awaited<ReturnType<typeof setup>>, args: string[] = [], keys = '', env: Record<string, string> = {}) {
  const command = [process.execPath, resolve('packages/cli/dist/bin.js'), 'open', ...args];
  return new Promise<{ output: string; exitCode: number; restored: boolean; sent: boolean }>((done, reject) => {
    const child = spawn('python3', [resolve('packages/cli/test/fixtures/human-cli-pty.py')], { stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '', errors = '';
    child.stdout.on('data', c => { output += c; }); child.stderr.on('data', c => { errors += c; });
    child.on('error', reject); child.on('close', code => { if (code) reject(new Error(errors)); else done(JSON.parse(output)); });
    child.stdin.end(JSON.stringify({ command, cwd: s.project, keys, inspect: join(s.root, 'orca.log'), env: { DESIGNCANVAS_RUNTIME_ROOT: s.runtime, ORCA_CLI_COMMAND: resolve('packages/cli/test/fixtures/fake-orca.mjs'), FAKE_ORCA_LOG: join(s.root, 'orca.log'), FAKE_ORCA_PROJECT: s.project, FAKE_ORCA_REDEEM: '1', ...env } }));
  });
}
async function noOpen(s: Awaited<ReturnType<typeof setup>>) {
  expect((await readdir(s.runtime, { recursive: true })).filter(path => !path.includes('/locks/00000000-0000-4000-8000-000000000000'))).toEqual(s.runtimeBefore);
  await expect(readFile(join(s.root, 'orca.log'))).rejects.toMatchObject({ code: 'ENOENT' });
}
it('renders a compact human task table and keeps the technical task revision in JSON', async () => {
  const s = await setup(['中文·收银台', 'Second task']);
  const json = await s.cli(['task', 'list']);
  expect(json.stdout.trim().split('\n')).toHaveLength(1);
  expect(json.envelope.data).toHaveLength(2);
  expect(json.envelope.data[0]).toHaveProperty('variants');
  expect(json.envelope.data[0].taskRevision).toBe(0);
  const human = await s.cli(['task', 'list'], undefined, false, false);
  expect(human.stdout).toMatch(/ID\s+VARIANTS\s+ARTBOARDS\s+VERSION\s+NAME/);
  expect(human.stdout).toContain('Unversioned');
  expect(human.stdout).toContain('中文·收银台'); expect(human.stdout).toContain('Second task');
  expect(human.stdout).not.toMatch(/"schemaVersion"|"variants"|"assets"|"createdAt"/);
  expect(human.stdout.trim().split('\n')).toHaveLength(3);
  await noOpen(s);
});
it('prints the same saved, draft and restored version in task list and open', async () => {
  const name = '中文·版本';
  const s = await setup([name]);
  const taskId = s.tasks[0]!.taskId;
  const base = { schemaVersion: 1, taskId };
  const artboard = document();
  const input = async (args: string[], fields = {}) => {
    const result = await s.cli(args, { ...base, ...fields });
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    return result.envelope.data;
  };
  const expectVersion = async (label: string, taskRevision: number, snapshotId: string) => {
    const listed = await s.cli(['task', 'list'], undefined, false, false);
    expect(listed.exitCode, listed.stderr).toBe(0);
    expect(listed.stdout).toContain(label);
    const shown = await input(['task', 'show']);
    expect(shown).toMatchObject({ taskRevision, designVersion: { label, snapshotId } });
    const opened = await terminal(s, ['--task', taskId, '--json']);
    expect(opened.exitCode, opened.output).toBe(0);
    expect(JSON.parse(opened.output).data).toMatchObject({ taskId, taskName: name, designVersion: shown.designVersion });
    const human = await terminal(s, ['--task', taskId]);
    expect(human.exitCode, human.output).toBe(0);
    expect(human.output.trim()).toBe(`Opened «${name}» · ${label} in Orca.`);
  };
  try {
    await input(['variant', 'create'], { baseTaskRevision: 0, variantId: randomUUID(), artboards: [artboard] });
    const saved = await input(['snapshot', 'create'], { baseTaskRevision: 1, name: 'Checkout', designScope: 'canvas' });
    await expectVersion('v1.0.0', 2, saved.id);
    await input(['transaction', 'apply'], { baseTaskRevision: 2, operations: [
      { type: 'node.patch', artboardId: artboard.id, nodeId: artboard.nodes[0]!.id, path: ['style', 'color'], value: 'red' },
    ] });
    await expectVersion('v1.0.0 · Draft', 3, saved.id);
    await input(['snapshot', 'create'], { baseTaskRevision: 3, name: 'Change text color', designScope: 'element' });
    await input(['snapshot', 'restore'], { baseTaskRevision: 4, snapshotId: saved.id });
    await expectVersion('v1.0.0', 5, saved.id);
  } finally { await s.cli(['stop']); }
});
it('shows empty and uninitialized human guidance without creating project data', async () => {
  const s = await setup([]);
  const empty = await s.cli(['task', 'list'], undefined, false, false);
  expect(empty.stdout).toMatch(/No tasks.*\/design/s);
  const opened = await terminal(s); expect(opened.output).toMatch(/No tasks.*\/design/s); expect(opened.exitCode).toBe(0);
  await noOpen(s);
  const fresh = await fixture();
  for (const args of [['open'], ['task', 'list']]) {
    const result = await fresh.cli(args, undefined, false, false);
    expect(result.exitCode).toBe(1); expect(result.stdout + result.stderr).toContain('/design');
    expect(result.stdout + result.stderr).not.toContain('run designcanvas-cli init');
  }
  expect(await readdir(fresh.project)).toEqual([]);
});
it('never selects a task in JSON, pipe, CI or known agent environments even with one task', async () => {
  const s = await setup(['Only']);
  const json = await s.cli(['open']);
  expect(json.exitCode).toBe(1); expect(json.envelope.error.code).toBe('INVALID_INPUT');
  expect(json.envelope.error.message).toContain('open --task <task-uuid>');
  const pipe = await s.cli(['open'], undefined, false, false);
  expect(pipe.exitCode).toBe(1); expect(pipe.stdout + pipe.stderr).toContain('open --task <task-uuid>');
  for (const env of [{ CI: '1' }, { CODEX_THREAD_ID: 'test' }, { CLAUDECODE: '1' }, { DESIGNCANVAS_SKILL_ENTRY: '1' }]) {
    const result = await terminal(s, [], '', env);
    expect(result.exitCode).toBe(1); expect(result.output).not.toContain('Choose a task');
    expect(result.output).toContain('open --task <task-uuid>');
  }
  await noOpen(s);
});
it('opens the single TTY task and displays a readable success without browser credentials', async () => {
  const s = await setup(['中文·Only']);
  try {
    const result = await terminal(s);
    expect(result.exitCode).toBe(0); expect(result.output).toContain('Opened «中文·Only» · Unversioned in Orca.');
    expect(result.output).not.toMatch(/https?:|"port"|"browserPageId"|[?&]t=/);
    const url = new URL(JSON.parse(await readFile(join(s.root, 'orca.log.state'), 'utf8')).url);
    expect(url.pathname).toBe('/studio'); expect(url.searchParams.get('taskId')).toBe(s.tasks[0]!.taskId);
  } finally { await s.cli(['stop']); }
});
it('uses arrow/Enter to choose exactly one task and preserves task ordering', async () => {
  const s = await setup(['First', '中文·Second']);
  const ordered = (await s.cli(['task', 'list'])).envelope.data;
  try {
    const result = await terminal(s, [], '\x1b[B\r');
    expect(result.exitCode).toBe(0); expect(result.sent).toBe(true); expect(result.restored).toBe(true);
    expect(result.output).toContain(`Opened «${ordered[1].name}» · Unversioned in Orca.`);
    const status = await s.cli(['status']); expect(status.envelope.data.tasks.map((t: any) => t.taskId)).toEqual([ordered[1].taskId]);
  } finally { await s.cli(['stop']); }
});
it.each(['\x1b', '\x03', '\x04'])('cancels a real terminal picker cleanly for %j before any open effects', async keys => {
  const s = await setup(['First', 'Second']);
  const result = await terminal(s, [], keys);
  expect(result.exitCode).toBe(0); expect(result.output).toContain('Cancelled.'); expect(result.restored).toBe(true);
  await noOpen(s);
});
it('never enters the picker for explicit input and retains strict invalid-input behavior', async () => {
  const s = await setup(['First', 'Second']); const taskId = s.tasks[0]!.taskId;
  for (const input of [{ schemaVersion: 1, extra: true }, { schemaVersion: 2 }, { schemaVersion: 1, taskId, extra: true }]) {
    const file = join(s.root, 'input.json'); await writeFile(file, JSON.stringify(input));
    const result = await terminal(s, ['--input', file]); expect(result.exitCode).toBe(1); expect(result.output).not.toContain('Choose a task');
  }
  const mismatch = await s.cli(['open', '--task', taskId], { schemaVersion: 1, taskId: s.tasks[1]!.taskId });
  expect(mismatch.envelope.error.code).toBe('INVALID_INPUT');
  for (const args of [['open', '--task', 'short-id'], ['open', '--task', taskId, '--task', taskId]]) expect((await s.cli(args)).envelope.error.code).toBe('INVALID_ARGUMENTS');
  await noOpen(s);
});
it('keeps explicit task opening available in agent environments and retains JSON result fields', async () => {
  const s = await setup(['Explicit']); const taskId = s.tasks[0]!.taskId;
  try {
    const result = await terminal(s, ['--task', taskId, '--json'], '', { CODEX_THREAD_ID: 'explicit-agent' });
    const envelope = JSON.parse(result.output);
    expect(envelope.data).toMatchObject({ schemaVersion: 1, taskId, browserPageId: 'page-1', reused: false });
    expect(envelope.data.port).toEqual(expect.any(Number));
    expect(result.output).not.toMatch(/https?:|[?&]t=/);
  } finally { await s.cli(['stop']); }
});
it('neutralizes terminal controls in names while JSON preserves their original bytes', async () => {
  const name = '中文·safe\x1b[31mRED\x1b[0m\nforged\rrow\t\u202eRTL\u2028line\x1b]0;fake title\x07';
  const s = await setup([name]);
  const human = await s.cli(['task', 'list'], undefined, false, false);
  expect(human.stdout).toContain('中文·safeRED');
  expect(human.stdout).not.toMatch(/[\x00-\x09\x0b-\x1f\x7f-\x9f\u202e\u2028]/u);
  expect(human.stdout.trim().split('\n')).toHaveLength(2);
  expect((await s.cli(['task', 'list'])).envelope.data[0].name).toBe(name);
});
it('rejects null input without treating it as a cancelled open', async () => {
  const s = await setup([]);
  const result = await s.cli(['task', 'list'], null);
  expect(result.exitCode).toBe(1); expect(result.envelope.error.code).toBe('INVALID_INPUT');
});
