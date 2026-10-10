import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openTask, readTask } from '@designcanvas/core';
import { executeOffline } from '../src/offline-client.js';
import { executeOnline } from '../src/server-client.js';
import { service } from '../../server/test/fixture.js';

it('rejects inline resources with exact online/offline errors and no canonical or projection mutation', async () => {
  const s = await service(); const root = openTask(s.project, s.taskId).root;
  const manifestPath = join(root, 'task.json'); const projectionPath = join(root, 'projections', `${s.artboard.id}.dc.html`);
  const before = await readFile(manifestPath); const projection = await readFile(projectionPath);
  for (const html of ['<img src="data:image/png;base64,AAAA">', '<img src="blob:http://127.0.0.1/opaque">', String.raw`<style>.x{background:url("d\61 ta:image/png;base64,AAAA")}</style><p class="x">Safe text</p>`]) {
    const input = { schemaVersion: 1, taskId: s.taskId, baseTaskRevision: 1, artboard: { id: s.artboard.id, name: 'Page', semanticSlot: 'page', width: 800, height: 600, html } };
    for (const execute of [() => executeOffline('artboard replace', input, s.project.root), () => executeOnline(s.project, 'artboard replace', input)]) await expect(execute()).rejects.toMatchObject({ code: 'UNIMPORTED_RESOURCE' });
    expect(await readFile(manifestPath)).toEqual(before); expect(await readFile(projectionPath)).toEqual(projection);
  }
});

it('exposes newer common fields across transports while every mutation family rejects untouched future bytes', async () => {
  const s = await service(); const path = join(openTask(s.project, s.taskId).root, 'task.json');
  const newer = { ...await readTask(s.project, s.taskId), schemaVersion: 2, opaqueFutureField: { keep: ['exact', 42] } }; const bytes = JSON.stringify(newer, null, 3); await writeFile(path, bytes);
  const input = { schemaVersion: 1, taskId: s.taskId };
  for (const show of [() => executeOffline('task show', input, s.project.root), () => executeOnline(s.project, 'task show', input)]) expect(await show()).toMatchObject({ readOnly: true, upgradeNotice: expect.stringMatching(/upgrade/i), name: newer.name });
  for (const command of ['task rename', 'snapshot create', 'transaction apply', 'task delete', 'variant create', 'artboard create'] as const) {
    const request = command === 'task rename' || command === 'snapshot create' ? { ...input, baseTaskRevision: 1, name: 'Do not write' } : command === 'transaction apply' ? s.patch(1, 'color', 'red') : command === 'variant create' ? { ...input, baseTaskRevision: 1 } : command === 'artboard create' ? { ...input, baseTaskRevision: 1, variantId: s.variantId, artboards: [s.artboard] } : input;
    for (const execute of [() => executeOffline(command, request, s.project.root), () => executeOnline(s.project, command, request)]) await expect(execute()).rejects.toMatchObject({ code: 'SCHEMA_TOO_NEW' });
  }
  expect(await readFile(path, 'utf8')).toBe(bytes);
});
