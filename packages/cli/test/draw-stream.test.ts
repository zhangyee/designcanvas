import { writeFile } from 'node:fs/promises';
import { spawn, spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { expect, it } from 'vitest';
import { importArtboardHtml } from '@designcanvas/core';
import { artboard, fixture } from './cli-fixture.js';

it('draw stream releases the task on stop, malformed input or EOF and commits only after an explicit finish', async () => {
  const f = await fixture();
  expect((await f.cli(['init'])).exitCode).toBe(0);
  const { taskId } = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Draw' })).envelope.data;
  const board = importArtboardHtml(artboard());
  const created = await f.cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 0, artboards: [board] });
  expect(created.exitCode, created.stderr).toBe(0);
  const revision = async () => (await f.cli(['task', 'show'], { schemaVersion: 1, taskId })).envelope.data.taskRevision;
  try {
    const ready = await f.cli(['open'], { schemaVersion: 1, taskId, browser: 'codex' });
    expect(ready.envelope.data).toMatchObject({ opened: false, browser: 'codex' });
    for (const scenario of ['stop', 'invalid', 'eof', 'finish']) {
      const finish = scenario === 'finish';
      const child = spawn(process.execPath, [resolve('packages/cli/dist/bin.js'), 'draw', 'stream', '--task', taskId, '--input', '-', '--json'], {
        cwd: f.project, env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: f.runtime },
      });
      const done = once(child, 'close');
      const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const read = async () => JSON.parse((await lines.next()).value);
      try {
        child.stdin.write(JSON.stringify({ schemaVersion: 1, artboardId: board.id, baseTaskRevision: 1 }) + '\n');
        expect(await read()).toMatchObject({ ok: true });
        if (scenario === 'stop' || scenario === 'invalid') {
          if (scenario === 'stop') child.kill('SIGINT');
          else child.stdin.end('bad json');
          expect(await read()).toMatchObject({ ok: false, error: { code: scenario === 'stop' ? 'DRAW_CANCELLED' : 'INVALID_INPUT' } });
          expect((await done)[0]).toBe(1);
          expect(await revision()).toBe(1);
          continue;
        }
        child.stdin.write('{"html":"<footer>');
        child.stdin.write('合'.repeat(4096) + '</footer>"}\n');
        expect(await read()).toMatchObject({ ok: true, data: { count: 1, visibleAt: null } });
        expect(await revision()).toBe(1);
        child.stdin.end(finish ? '{"finish":true}\n' : '');
        expect(await read()).toMatchObject(finish ? { ok: true, data: { revision: 2 } } : { ok: false, error: { code: 'DRAW_INCOMPLETE' } });
        expect((await done)[0]).toBe(finish ? 0 : 1);
        expect(await revision()).toBe(finish ? 2 : 1);
      } finally { if (child.exitCode === null) child.kill(); }
    }
  } finally { await f.cli(['stop']); }
}, process.env.CI ? undefined : 30_000);

it('creates the next board directly from a header file before receiving any stdin', async () => {
  const f = await fixture();
  expect((await f.cli(['init'])).exitCode).toBe(0);
  const { taskId } = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Serial' })).envelope.data;
  const variant = await f.cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 0, artboards: [importArtboardHtml(artboard())] });
  const path = resolve(f.root, 'header.json');
  await writeFile(path, JSON.stringify({
    schemaVersion: 1, variantId: variant.envelope.data.id, baseTaskRevision: 1,
    regions: [{ x: 0, y: 80, width: 300, height: 120 }],
    artboard: { ...artboard('Records'), html: '<header>记录</header>', canvasGroup: 'Health' },
  }));
  try {
    expect((await f.cli(['open'], { schemaVersion: 1, taskId, browser: 'codex' })).exitCode).toBe(0);
    const child = spawn(process.execPath, [resolve('packages/cli/dist/bin.js'), 'draw', 'stream', '--task', taskId, '--input', path, '--json'], {
      cwd: f.project, env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: f.runtime },
    });
    const done = once(child, 'close');
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    const read = async () => JSON.parse((await lines.next()).value);
    try {
      const header = await read();
      expect(header).toMatchObject({ ok: true, data: { baseTaskRevision: 2, artboardId: expect.any(String) } });
      const context = async () => (await f.cli(['context'], { schemaVersion: 1, taskId, artboardId: header.data.artboardId })).envelope.data;
      expect(await context()).toMatchObject({ taskRevision: 2, artboard: { projectData: { dcCanvas: { group: 'Health' } } } });
      child.stdin.end('{"html":"<section>年糕</section>"}\n{"finish":true}\n');
      expect(await read()).toMatchObject({ ok: true, data: { count: 1 } });
      expect(await read()).toMatchObject({ ok: true, data: { revision: 3 } });
      expect((await done)[0]).toBe(0);
      const saved = JSON.stringify((await context()).artboard);
      expect(saved).toContain('记录');
      expect(saved).toContain('年糕');
    } finally { if (child.exitCode === null) child.kill(); }
  } finally { await f.cli(['stop']); }
}, process.env.CI ? undefined : 30_000);

it('rejects the removed offline flag in both entry points', async () => {
  const f = await fixture();
  const args = ['draw', 'stream', '--offline'];
  expect((await f.cli(args)).envelope.error.code).toBe('INVALID_ARGUMENTS');
  const skill = spawnSync(process.execPath, [resolve('skills/design/scripts/designcanvas.mjs'), ...args, '--json'], { cwd: f.project, encoding: 'utf8' });
  expect(JSON.parse(skill.stdout)).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } });
});

it.runIf(process.platform === 'darwin')('preserves the board and Studio through denied startup and connection, then resumes live drawing', async () => {
  const f = await fixture();
  expect((await f.cli(['project', 'ensure'])).exitCode).toBe(0);
  const { taskId } = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Live' })).envelope.data;
  const board = importArtboardHtml(artboard());
  const variant = await f.cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 0, artboards: [board] });
  expect(variant.exitCode).toBe(0);
  const run = (deny: 'network-bind' | 'network-outbound' | null, command: string[], ...records: object[]) => {
    const argv = [process.execPath, resolve('skills/design/scripts/designcanvas.mjs'), ...command, '--project', f.project, '--task', taskId, '--input', '-', '--json'];
    if (deny) argv.unshift('/usr/bin/sandbox-exec', '-p', `(version 1)(allow default)(deny ${deny})(deny sysctl-read (sysctl-name "kern.bootsessionuuid"))`);
    const { stdout, stderr } = spawnSync(argv[0]!, argv.slice(1), {
      env: { ...process.env, HOME: f.root, DESIGNCANVAS_RUNTIME_ROOT: f.runtime }, timeout: process.env.CI ? 30_000 : 15_000, encoding: 'utf8',
      input: records.map(record => JSON.stringify(record)).join('\n') + '\n',
    });
    expect(stdout, stderr).not.toBe('');
    expect(stderr).not.toContain(f.root);
    return stdout.trim().split('\n').map(line => JSON.parse(line));
  };
  const open = { schemaVersion: 1, browser: 'codex' };
  const header = { schemaVersion: 1, artboardId: board.id, baseTaskRevision: 1, expectedCount: 1 };
  const records = [header, { html: '<footer>Live section</footer>' }, { finish: true }];
  const stream = ['draw', 'stream'];
  try {
    expect(run('network-bind', ['open'], open)).toMatchObject([{ ok: false, error: {
      code: 'SERVER_LISTEN_DENIED', message: expect.stringMatching(/permission.*127\.0\.0\.1/), retryable: true,
    } }]);
    expect((await f.cli(['status'])).envelope.data.running).toBe(false);
    expect(run(null, stream, ...records)).toMatchObject([{ ok: false, error: { code: 'SERVER_OFFLINE' } }]);
    const [ready] = run(null, ['open'], open);
    expect(ready).toMatchObject({ ok: true, data: { opened: false, browser: 'codex' } });
    expect(run('network-outbound', stream, ...records)).toMatchObject([{ ok: false, error: { code: 'RUNTIME_ACCESS_DENIED' } }]);
    expect((await f.cli(['status'])).envelope.data).toMatchObject({ running: true, port: ready.data.port });
    expect((await f.cli(['task', 'show'], { schemaVersion: 1, taskId })).envelope.data.taskRevision).toBe(1);
    expect(run(null, stream, ...records)).toMatchObject([
      { ok: true, data: { artboardId: board.id } }, { ok: true, data: { count: 1 } }, { ok: true, data: { revision: 2 } },
    ]);
    const context = (await f.cli(['context'], { schemaVersion: 1, taskId, artboardId: board.id })).envelope.data;
    expect(JSON.stringify(context.artboard)).toContain('Pay securely');
    expect(JSON.stringify(context.artboard)).toContain('Live section');
  } finally { await f.cli(['stop']); }
}, process.env.CI ? 90_000 : 45_000);
