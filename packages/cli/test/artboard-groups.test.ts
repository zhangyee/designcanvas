import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { createTask, importArtboardHtml, initializeProject } from '@designcanvas/core';
import { executeOffline } from '../src/offline-client.js';
import { artboard, fixture } from './cli-fixture.js';

async function canvas() {
  const { project: root, runtime: runtimeRoot } = await fixture();
  const project = await initializeProject(root, { runtimeRoot });
  const { taskId } = await createTask(project, { name: 'Canvas groups' });
  const task = { schemaVersion: 1, taskId };
  const variantId = randomUUID();
  const execute = (command: string, input: Record<string, unknown>) => executeOffline(command, { ...task, ...input }, root, { runtimeRoot });
  await execute('variant create', { variantId, baseTaskRevision: 0 });
  return { execute, variantId };
}

it('stores trimmed HTML artboard groups and retains independent batch results', async () => {
  const { execute, variantId } = await canvas();
  const id = randomUUID();
  await expect(execute('artboard create', {
    variantId, baseTaskRevision: 1,
    artboards: [
      { ...artboard('Search'), id, canvasGroup: '  搜索与筛选  ' },
      { ...artboard('Blank'), canvasGroup: ' \t ' },
      { ...artboard('Invalid'), canvasGroup: 7 },
      { ...artboard('Inline asset'), html: '<img src="data:image/png;base64,AAAA">', canvasGroup: 'Assets' },
      artboard('Legacy'),
    ],
  })).rejects.toMatchObject({
    code: 'PARTIAL_FAILURE', details: { revision: 3, results: [
      { ok: true, data: { artboardId: id, revision: 2 } },
      { ok: false, error: { code: 'INVALID_INPUT' } },
      { ok: false, error: { code: 'INVALID_INPUT' } },
      { ok: false, error: { code: 'UNIMPORTED_RESOURCE' } },
      { ok: true, data: { name: 'Legacy', revision: 3 } },
    ] },
  });
  await expect(execute('context', { artboardId: id })).resolves.toMatchObject({ artboard: { projectData: { dcCanvas: { group: '搜索与筛选' } } } });
});

it('keeps manual artboard positions across HTML replacements and leaves full documents authoritative', async () => {
  const { execute, variantId } = await canvas();
  const document = importArtboardHtml(artboard('Existing'));
  document.projectData.dcCanvas = { x: -12, group: 'Existing group' };
  await execute('artboard create', { variantId, baseTaskRevision: 1, artboards: [document] });

  const replacement = { ...artboard('Replacement'), id: document.id };
  await expect(execute('artboard replace', { baseTaskRevision: 2, artboard: replacement })).resolves.toMatchObject({ revision: 3 });
  await expect(execute('context', { artboardId: document.id })).resolves.toMatchObject({
    artboard: { name: 'Replacement', projectData: { dcCanvas: { x: -12, group: 'Existing group' } } },
  });

  const regrouped = { ...replacement, canvasGroup: '  Account  ' };
  await expect(execute('artboard replace', { baseTaskRevision: 2, artboard: regrouped })).rejects.toMatchObject({
    code: 'REVISION_CONFLICT', details: { currentRevision: 3 },
  });
  await expect(execute('artboard replace', { baseTaskRevision: 3, artboard: { ...regrouped, canvasGroup: '' } })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  await expect(execute('artboard replace', { baseTaskRevision: 3, artboard: regrouped })).resolves.toMatchObject({ revision: 4 });
  await expect(execute('context', { artboardId: document.id })).resolves.toMatchObject({
    artboard: { projectData: { dcCanvas: { x: -12, group: 'Account' } } },
  });

  const explicit = importArtboardHtml(replacement);
  explicit.projectData.dcCanvas = { y: 120 };
  await expect(execute('artboard replace', { baseTaskRevision: 4, artboard: explicit })).resolves.toMatchObject({ revision: 5 });
  const result = await execute('context', { artboardId: document.id }) as { artboard: typeof explicit };
  expect(result.artboard.projectData.dcCanvas).toEqual({ y: 120 });
});
