import { chmod, readFile, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { getObject, openTask, putObject, projectArtboard, importArtboardHtml } from '@designcanvas/core';
import { service } from '../packages/server/test/fixture.js';

it('rejects hostile active HTML/URLs through the real sanitizer and authenticated server boundary', async () => {
  const f = await service(); const browser = await f.browser();
  const response = await fetch(f.origin + '/commands', { method: 'POST', headers: { cookie: browser.cookie, origin: 'https://hostile.invalid', 'x-csrf-token': browser.csrf, 'content-type': 'application/json' }, body: JSON.stringify({ command: 'task rename', input: { schemaVersion: 1, taskId: f.taskId, baseTaskRevision: 1, name: 'Hostile' } }) });
  expect(response.status).toBe(403);
  const document = importArtboardHtml({ name: 'Safe', semanticSlot: 'safe', width: 20, height: 20, html: '<script>active()</script><img onerror="active()" src="javascript:active()"><iframe src="https://hostile.invalid"></iframe><a href="file:///private/token">Link</a><style>body{background:url(https://hostile.invalid)}</style>' });
  const projection = projectArtboard(document); expect(projection).not.toMatch(/active\(\)|hostile\.invalid|file:\/\//); expect(projection).toContain('Link');
});

it('rejects CSRF omissions, expired/replayed browser tokens, unsafe object IDs and symlink escape', async () => {
  const f = await service({ browserTokenMs: 1 }); const expired = await f.open(); await new Promise(resolve => setTimeout(resolve, 10)); expect((await fetch(expired, { redirect: 'manual' })).status).toBe(401);
  const live = await service(); const open = await live.open(); expect((await fetch(open, { redirect: 'manual' })).status).toBe(303); expect((await fetch(open, { redirect: 'manual' })).status).toBe(401);
  const browser = await live.browser(); expect((await fetch(live.origin + '/commands', { method: 'POST', headers: { cookie: browser.cookie, origin: live.origin, 'content-type': 'application/json' }, body: '{}' })).status).toBe(403);
  const task = openTask(live.project, live.taskId); await expect(getObject(task, '../server.json')).rejects.toMatchObject({ code: 'INVALID_OBJECT_ID' });
  const sha = await putObject(task, Buffer.from('private-bytes')); const path = join(task.root, 'objects', sha); const original = await readFile(path);
  await chmod(path, 0o644); expect(await getObject(task, sha)).toEqual(original);
  const outside = join(live.root, 'outside'); await symlink(path, outside); const objectLink = 'a'.repeat(64); await symlink(outside, join(task.root, 'objects', objectLink));
  await expect(getObject(task, objectLink)).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
});
