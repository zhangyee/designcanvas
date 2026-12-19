import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { fixture } from './cli-fixture.js';

it('shows terminal help when invoked without a command or with either help flag', async () => {
  const { cli, project, runtime, root } = await fixture(true, { fakeOrca: true });
  const bare = await cli([], undefined, false, false);
  expect(bare).toMatchObject({ exitCode: 0, stderr: '' });
  expect(bare.stdout).toContain('designcanvas-cli task list');
  expect(bare.stdout).toContain('designcanvas-cli open 77f0f57c');
  expect(bare.stdout).toContain('--project');
  expect(bare.stdout).toContain('--input');
  expect(bare.stdout).toContain('--json');
  for (const flag of ['-h', '--help', 'help']) {
    expect(await cli([flag], undefined, false, false)).toMatchObject({ exitCode: 0, stdout: bare.stdout, stderr: '' });
  }
  expect(await readdir(project)).toEqual([]);
  expect(await readdir(runtime)).toEqual([]);
  expect((await readdir(root)).sort()).toEqual(['project', 'runtime']);
});

it('provides command-specific examples without opening a project or reading input', async () => {
  const { cli, root } = await fixture();
  const open = await cli(['open', '--help', '--project', join(root, 'missing'), '--input', join(root, 'missing.json')], undefined, false, false);
  expect(open).toMatchObject({ exitCode: 0, stderr: '' });
  expect(open.stdout).toContain('designcanvas-cli open --task 77f0f57c');
  expect(open.stdout).toContain('UUID');
  const tasks = await cli(['--help', 'task', 'list'], undefined, false, false);
  expect(tasks).toMatchObject({ exitCode: 0, stderr: '' });
  expect(tasks.stdout).toContain('designcanvas-cli task list --json');
  const pdf = await cli(['help', 'export', 'pdf'], undefined, false, false);
  expect(pdf).toMatchObject({ exitCode: 0, stderr: '' });
  expect(pdf.stdout).toContain('designcanvas-cli export pdf --task');
  expect(pdf.stdout).toContain('"outputDirectory"');
  expect(pdf.stdout).toContain('"schemaVersion":1');
  expect((await cli(['export', '--help'], undefined, false, false)).stdout).toContain('export png');
});

it('keeps help machine-readable on request and reports invalid invocations', async () => {
  const { cli } = await fixture();
  const help = await cli(['help', 'export', 'png']);
  expect(help).toMatchObject({ exitCode: 0, stderr: '', envelope: { schemaVersion: 1, ok: true, data: { command: 'export png', help: expect.stringContaining('designcanvas-cli export png --task') } } });
  expect(help.stdout.trim().split('\n')).toHaveLength(1);
  for (const args of [['help', 'unknown'], ['unknown', '--help']]) {
    expect(await cli(args)).toMatchObject({ exitCode: 1, envelope: { ok: false, error: { code: 'UNKNOWN_COMMAND' } } });
  }
  for (const args of [['open', '--help', '--bogus'], ['open', '--help', '-h'], ['open', '--input', '--help']]) {
    expect(await cli(args)).toMatchObject({ exitCode: 1, envelope: { ok: false, error: { code: 'INVALID_ARGUMENTS' } } });
  }
  expect((await cli(['open', '--input', '-h'])).envelope.error.code).toBe('INPUT_NOT_FOUND');
});
