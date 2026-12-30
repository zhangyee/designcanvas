import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { artboard, fixture } from './cli-fixture.js';
import { service } from '../../server/test/fixture.js';
import { createTask, readTask } from '@designcanvas/core';

it('renames an existing variant through the compiled CLI and persists Unicode across fresh list/show processes', async () => {
  const { cli, project } = await fixture(); await cli(['init']);
  const taskId = (await cli(['task', 'create'], { schemaVersion: 1, name: 'Existing task' })).envelope.data.taskId;
  const variant = (await cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 0 })).envelope.data;
  await cli(['artboard', 'create'], { schemaVersion: 1, taskId, variantId: variant.id, baseTaskRevision: 1, artboards: [artboard()] });
  const input = { schemaVersion: 1, taskId, variantId: variant.id, baseTaskRevision: 2, name: '极简 · Minimal' };
  const before = (await cli(['task', 'show'], { schemaVersion: 1, taskId })).envelope.data;
  const result = await cli(['variant', 'rename'], input);
  expect(result.exitCode).toBe(0); expect(result.stderr).toBe(''); expect(result.stdout.trim().split('\n')).toHaveLength(1);
  expect(result.envelope).toEqual({ schemaVersion: 1, ok: true, data: { taskId, revision: 3, changedArtboards: [] } });
  const expected = [{ ...before.variants[0], name: '极简 · Minimal' }];
  expect((await cli(['variant', 'list'], { schemaVersion: 1, taskId })).envelope.data).toEqual(expected);
  expect((await cli(['task', 'show'], { schemaVersion: 1, taskId })).envelope.data).toMatchObject({ taskRevision: 3, variants: expected, snapshots: before.snapshots });
  const path = join(project, '.designcanvas', 'tasks', taskId, 'task.json'); const bytes = await readFile(path);
  const stale = await cli(['variant', 'rename'], { ...input, name: 'Stale' }, true);
  expect(stale.exitCode).not.toBe(0); expect(stale.envelope).toMatchObject({ ok: false, error: { code: 'REVISION_CONFLICT', retryable: true, details: { currentRevision: 3 } } });
  expect(await readFile(path)).toEqual(bytes);
  for (const name of ['', ' \t\n', '\u3000']) {
    const invalid = await cli(['variant', 'rename'], { ...input, baseTaskRevision: 3, name });
    expect(invalid.envelope).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } }); expect(await readFile(path)).toEqual(bytes);
  }
}, process.env.CI ? 60_000 : 15_000);

it('exposes the stable browser command only within its authenticated task session and revision', async () => {
  const s = await service(); const browser = await s.browser();
  const other = await createTask(s.project, { name: 'Other task' });
  const headers = { cookie: browser.cookie, origin: s.origin, 'x-csrf-token': browser.csrf, 'content-type': 'application/json' };
  const input = { schemaVersion: 1, taskId: s.taskId, variantId: s.variantId, baseTaskRevision: 1, name: '极简 · Browser' };
  const post = (request: typeof input, requestHeaders = headers) => fetch(s.origin + '/commands', { method: 'POST', headers: requestHeaders, body: JSON.stringify({ command: 'variant rename', input: request }) });
  expect((await post({ ...input, taskId: other.taskId })).status).toBe(403);
  expect((await post(input, { ...headers, 'x-csrf-token': '' })).status).toBe(403);
  expect((await post(input, { ...headers, origin: 'https://evil.test' })).status).toBe(403);
  expect((await readTask(s.project, s.taskId)).taskRevision).toBe(1);
  const response = await post(input); expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, data: { taskId: s.taskId, revision: 2, changedArtboards: [] } });
  expect((await readTask(s.project, s.taskId)).variants[0]!.name).toBe('极简 · Browser');
  const stale = await post({ ...input, name: 'Stale' });
  expect(await stale.json()).toMatchObject({ ok: false, error: { code: 'REVISION_CONFLICT' } });
  expect((await readTask(s.project, s.taskId)).variants[0]!.name).toBe('极简 · Browser');
});
