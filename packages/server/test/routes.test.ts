import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createTask, openTask, putObject, applyTransaction, importArtboardHtml } from '@designcanvas/core';
import { service } from './fixture.js';
it('regenerates tampered projections and authorizes referenced asset hashes by browser task', async () => {
  const s = await service(); const b = await s.browser(); const headers = { cookie: b.cookie };
  const sha = await putObject(openTask(s.project, s.taskId), Buffer.from('safe binary'));
  const doc = importArtboardHtml({ id: s.artboard.id, name: 'Asset', semanticSlot: 'asset', width: 800, height: 600, html: `<img src="/assets/${sha}">` });
  await applyTransaction(s.project, { schemaVersion: 1, taskId: s.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: doc }] });
  await writeFile(join(s.project.dataRoot, 'tasks', s.taskId, 'projections', `${s.artboard.id}.dc.html`), '<script>poison()</script>');
  const projection = await fetch(`${s.origin}/tasks/${s.taskId}/artboards/${s.artboard.id}/projection`, { headers });
  expect(projection.status).toBe(200); expect(await projection.text()).not.toContain('poison');
  expect(projection.headers.get('content-security-policy')).toContain("script-src 'none'");
  const asset = await fetch(`${s.origin}/assets/${sha}`, { headers });
  expect(asset.status).toBe(200); expect(await asset.text()).toBe('safe binary'); expect(asset.headers.get('x-content-type-options')).toBe('nosniff');
  const other = await createTask(s.project, { name: 'Private' });
  const secret = await putObject(openTask(s.project, other.taskId), Buffer.from('secret'));
  for (const path of [`/assets/${secret}`, `/assets/${'a'.repeat(64)}`, '/assets/..%2f..%2fetc%2fpasswd', `/tasks/${other.taskId}/manifest`, '/files?path=/etc/passwd']) expect((await fetch(s.origin + path, { headers })).status).toBeGreaterThanOrEqual(400);
  expect((await fetch(`${s.origin}/assets/${sha}`)).status).toBe(401);
});
it('does not authorize an unreferenced object just because its URL appears in visible text', async () => {
  const s = await service(); const b = await s.browser();
  const sha = await putObject(openTask(s.project, s.taskId), Buffer.from('orphan private object'));
  const doc = importArtboardHtml({ id: s.artboard.id, name: 'Text', semanticSlot: 'text', width: 800, height: 600, html: `<p>/assets/${sha}</p>` });
  await applyTransaction(s.project, { schemaVersion: 1, taskId: s.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: doc }] });
  expect((await fetch(`${s.origin}/assets/${sha}`, { headers: { cookie: b.cookie } })).status).toBe(400);
});
