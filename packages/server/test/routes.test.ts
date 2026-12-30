import { createHash, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createTask, openTask, putObject, applyTransaction, importArtboardHtml } from '@designcanvas/core';
import { png } from '../../../test/fixtures/assets.js';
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
it('serves an imported image while the active drawing references it', async () => {
  const s = await service();
  const { cookie } = await s.browser();
  const artboard = importArtboardHtml({ id: s.artboard.id, name: 'Preview', semanticSlot: 'preview', width: 800, height: 600, html: '<header>Window Atlas</header>' });
  const { revision } = await applyTransaction(s.project, {
    schemaVersion: 1, taskId: s.taskId, baseTaskRevision: 1,
    operations: [
      { type: 'artboard.replace', artboard },
      { type: 'asset.import', encoding: 'base64', mediaType: 'image/png', data: png.toString('base64') },
    ],
  });
  const drawingId = randomUUID();
  const draw = async (type: string, fields = {}) => {
    const response = await s.cli('/internal/draw', { type, taskId: s.taskId, drawingId, ...fields });
    const result = await response.json();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  };
  const path = '/assets/' + createHash('sha256').update(png).digest('hex');
  const image = () => fetch(s.origin + path, { headers: { cookie } });
  await draw('begin', { artboardId: s.artboard.id, baseTaskRevision: revision, continuous: true });
  await draw('append', { index: 0, html: `<p>${path}</p>` });
  expect((await image()).status).toBe(400);
  await draw('append', { index: 1, html: `<img src="${path}" alt="Window view">` });
  const preview = await image();
  expect(preview.status).toBe(200);
  expect(preview.headers.get('content-type')).toBe('image/png');
  expect(Buffer.from(await preview.arrayBuffer())).toEqual(png);
  await draw('cancel');
  expect((await image()).status).toBe(400);
});
it.each(['stylesheet', 'inline'] as const)('serves assets referenced in %s CSS custom properties', async kind => {
  const s = await service(); const b = await s.browser();
  const sha = await putObject(openTask(s.project, s.taskId), Buffer.from(`custom-property-${kind}`));
  const declaration = `--bg:url(/assets/${sha});background:var(--bg)`;
  const html = kind === 'stylesheet' ? `<style>.tile{${declaration}}</style><div class="tile">Tile</div>` : `<div style="${declaration}">Tile</div>`;
  const doc = importArtboardHtml({ id: s.artboard.id, name: 'Custom property', semanticSlot: 'tile', width: 800, height: 600, html });
  await applyTransaction(s.project, { schemaVersion: 1, taskId: s.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: doc }] });
  const projection = await fetch(`${s.origin}/tasks/${s.taskId}/artboards/${s.artboard.id}/projection`, { headers: { cookie: b.cookie } });
  expect(await projection.text()).toContain(`--bg:url(/assets/${sha})`);
  const response = await fetch(`${s.origin}/assets/${sha}`, { headers: { cookie: b.cookie } });
  expect(response.status).toBe(200); expect(await response.text()).toBe(`custom-property-${kind}`);
});
