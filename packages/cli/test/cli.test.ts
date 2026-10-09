import { randomUUID } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { artboard, brief, fixture } from './cli-fixture.js';
import { importArtboardHtml } from '@designcanvas/core';

it('runs the registered public executable after the workspace build', async () => {
  const { cli } = await fixture(true);
  const result = await cli(['init'], { schemaVersion: 1 });
  expect(result.exitCode).toBe(0);
  expect(result.envelope).toMatchObject({ schemaVersion: 1, ok: true });
  expect(result.stderr).toBe('');
});

it('executes the compiled bin and emits exactly one success JSON value for stdin and file input', async () => {
  const { cli } = await fixture();
  expect((await cli(['init'], { schemaVersion: 1 })).exitCode).toBe(0);
  for (const file of [false, true]) {
    const result = await cli(['task', 'create'], { schemaVersion: 1, name: 'Checkout' }, file);
    expect(result.exitCode).toBe(0);
    expect(result.envelope).toMatchObject({ schemaVersion: 1, ok: true, data: { name: 'Checkout', taskRevision: 0 } });
    expect(result.stdout.trim().split('\n')).toHaveLength(1);
    expect(result.stderr).toBe('');
  }
  expect((await cli(['task', 'list'], { schemaVersion: 1 })).envelope.data).toHaveLength(2);
});

it('rejects malformed input, unknown flags and commands with nonzero envelopes and no stack leaks', async () => {
  const { cli, root } = await fixture();
  await cli(['init']);
  const invalid = join(root, 'invalid.json'); await writeFile(invalid, '{bad JSON');
  for (const [args, input, code] of [
    [['task', 'create'], { schemaVersion: 1, name: '' }, 'INVALID_INPUT'],
    [['task', 'create'], { schemaVersion: 2, name: 'Future' }, 'SCHEMA_TOO_NEW'],
    [['task', 'create'], { schemaVersion: 1, name: 'Extra', annotationBody: 'Do not store' }, 'INVALID_INPUT'],
    [['unknown'], undefined, 'UNKNOWN_COMMAND'],
    [['task', 'list', '--bogus'], undefined, 'INVALID_ARGUMENTS'],
    [['task', 'create', '--input', invalid], undefined, 'INVALID_JSON'],
    [['task', 'create', '--input', join(root, 'missing.json')], undefined, 'INPUT_NOT_FOUND'],
  ] as const) {
    const result = await cli([...args], input);
    expect(result.exitCode).not.toBe(0);
    expect(result.envelope).toMatchObject({ schemaVersion: 1, ok: false, error: { code, retryable: false } });
    expect(result.stdout.trim().split('\n')).toHaveLength(1);
    expect(result.stderr).not.toBe('');
    expect(result.stdout + result.stderr).not.toMatch(/\n\s+at /);
  }
  expect((await cli(['task', 'list'])).envelope.data).toEqual([]);
});

it('supports complete task lifecycle and detects stale revision writes', async () => {
  const { cli } = await fixture(); await cli(['init']);
  const created = await cli(['task', 'create'], { schemaVersion: 1, name: 'Checkout' });
  expect(created.exitCode).toBe(0); const taskId = created.envelope.data.taskId;
  expect((await cli(['task', 'show'], { schemaVersion: 1, taskId })).envelope.data.name).toBe('Checkout');
  expect((await cli(['task', 'rename'], { schemaVersion: 1, taskId, baseTaskRevision: 0, name: 'Payment' })).envelope.data.taskRevision).toBe(1);
  const conflict = await cli(['transaction', 'apply'], { schemaVersion: 1, taskId, baseTaskRevision: 0, operations: [{ type: 'task.rename', name: 'Stale' }] }, true);
  expect(conflict.exitCode).not.toBe(0);
  expect(conflict.envelope).toMatchObject({ ok: false, error: { code: 'REVISION_CONFLICT', retryable: true, details: { currentRevision: 1 } } });
  expect(conflict.stdout + conflict.stderr).not.toMatch(/\n\s+at /);
  expect((await cli(['task', 'delete'], { schemaVersion: 1, taskId })).exitCode).toBe(0);
  expect((await cli(['task', 'list'])).envelope.data).toEqual([]);
  expect((await cli(['task', 'restore'], { schemaVersion: 1, taskId })).envelope.data.name).toBe('Payment');
});

it('round trips briefs through revision-checked transactions and immutable objects', async () => {
  const { cli, project } = await fixture(); await cli(['init']);
  const created = await cli(['task', 'create'], { schemaVersion: 1, name: 'Checkout' });
  expect(created.exitCode).toBe(0); const taskId = created.envelope.data.taskId;
  expect((await cli(['brief', 'show'], { schemaVersion: 1, taskId })).envelope.data).toBeNull();
  expect((await cli(['brief', 'set'], { schemaVersion: 1, taskId, baseTaskRevision: 0, brief })).envelope.data.revision).toBe(1);
  expect((await cli(['brief', 'show'], { schemaVersion: 1, taskId }, true)).envelope.data).toEqual(brief);
  const stale = await cli(['brief', 'set'], { schemaVersion: 1, taskId, baseTaskRevision: 0, brief: { ...brief, confirmed: true } });
  expect(stale.envelope.error.code).toBe('REVISION_CONFLICT');
  const manifest = JSON.parse(await readFile(join(project, '.designcanvas', 'tasks', taskId, 'task.json'), 'utf8'));
  expect(manifest.briefObject).toMatch(/^[a-f0-9]{64}$/);
  expect((await cli(['brief', 'show'], { schemaVersion: 1, taskId })).envelope.data.confirmed).toBe(false);
});

it('creates and replaces artboards, exports sanitized HTML, and restores snapshots without renumbering variants', async () => {
  const { cli } = await fixture(); await cli(['init']);
  const created = await cli(['task', 'create'], { schemaVersion: 1, name: 'Checkout' });
  expect(created.exitCode).toBe(0); const taskId = created.envelope.data.taskId;
  const variant = await cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 0 });
  expect(variant.envelope.data).toMatchObject({ number: 1, name: 'Variant #1' }); const variantId = variant.envelope.data.id;
  const made = await cli(['artboard', 'create'], { schemaVersion: 1, taskId, variantId, baseTaskRevision: 1, artboards: [artboard()] });
  expect(made.envelope.data.results[0].ok).toBe(true); const artboardId = made.envelope.data.results[0].data.artboardId;
  const saved = await cli(['snapshot', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 2, name: 'Original' });
  expect(saved.envelope.data.name).toBe('Original'); const snapshotId = saved.envelope.data.id;
  const replacement = await cli(['artboard', 'replace'], { schemaVersion: 1, taskId, baseTaskRevision: 3, artboard: { ...artboard(), id: artboardId, html: '<h1>Updated</h1><script>bad()</script>' } });
  expect(replacement.envelope.data.revision).toBe(4);
  const html = await cli(['artboard', 'export-html'], { schemaVersion: 1, taskId, artboardId });
  expect(html.envelope.data.html).toContain('Updated'); expect(html.envelope.data.html).not.toContain('bad()');
  expect((await cli(['artboard', 'list'], { schemaVersion: 1, taskId, variantId })).envelope.data).toHaveLength(1);
  const next = await cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 4, name: 'Alternative' });
  expect(next.envelope.data.number).toBe(2);
  expect((await cli(['snapshot', 'list'], { schemaVersion: 1, taskId })).envelope.data.some((item: any) => item.id === snapshotId)).toBe(true);
  expect((await cli(['snapshot', 'restore'], { schemaVersion: 1, taskId, snapshotId, baseTaskRevision: 5 })).envelope.data.revision).toBe(6);
  const restored = await cli(['artboard', 'export-html'], { schemaVersion: 1, taskId, artboardId });
  expect(restored.envelope.data.html).toContain('Pay securely'); expect(restored.envelope.data.html).not.toContain('Updated');
  expect((await cli(['variant', 'list'], { schemaVersion: 1, taskId })).envelope.data.map((item: any) => item.number)).toEqual([1]);
  expect((await cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 6 })).envelope.data.number).toBe(3);
});

it('returns a requested node with minimal parent and adjacent sibling summaries and rejects stale or missing targets', async () => {
  const { cli, project } = await fixture(); await cli(['init']);
  const created = await cli(['task', 'create'], { schemaVersion: 1, name: 'Checkout' });
  expect(created.exitCode).toBe(0); const taskId = created.envelope.data.taskId;
  const variant = await cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 0 });
  const variantId = variant.envelope.data.id;
  const made = await cli(['artboard', 'create'], { schemaVersion: 1, taskId, variantId, baseTaskRevision: 1, artboards: [artboard(), { ...artboard('Secret'), html: '<h1>Unrelated secret</h1>' }] });
  const artboardId = made.envelope.data.results[0].data.artboardId;
  const taskRoot = join(project, '.designcanvas', 'tasks', taskId);
  const manifest = JSON.parse(await readFile(join(taskRoot, 'task.json'), 'utf8'));
  const ref = manifest.variants[0].artboards[0];
  const bytes = await readFile(join(taskRoot, 'objects', ref.object), 'utf8'); const document = JSON.parse(bytes);
  const nodeId = document.nodes[2].id;
  const input = { schemaVersion: 1, taskId, artboardId, nodeId, taskRevision: 3, artboardRevision: 1 };
  const context = await cli(['context'], input);
  expect(context.exitCode).toBe(0);
  expect(context.envelope.data.node).toMatchObject({ metadata: { id: nodeId }, component: { tagName: 'p' } });
  expect(context.envelope.data.parent).toMatchObject({ tagName: 'main' });
  expect(context.envelope.data.siblings.map((item: any) => item.tagName)).toEqual(['h1', 'button']);
  expect(context.stdout).not.toContain('Unrelated secret'); expect(context.stdout).not.toContain('projectData');
  const stale = await cli(['context'], { ...input, artboardRevision: 0 });
  expect(stale.exitCode).not.toBe(0); expect(stale.envelope.error.code).toBe('STALE_TARGET');
  expect(stale.envelope.error.details).toMatchObject({ taskRevision: 3, artboardRevision: 1 });
  expect((await cli(['context'], { ...input, nodeId: randomUUID() })).envelope.error.code).toBe('NODE_NOT_FOUND');
  expect((await cli(['context'], { ...input, artboardId: randomUUID() })).envelope.error.code).toBe('ARTBOARD_NOT_FOUND');
  const board = await cli(['context'], { schemaVersion: 1, taskId, artboardId });
  expect(board.envelope.data.artboard.id).toBe(artboardId); expect(board.stdout).not.toContain('Unrelated secret');
  expect((await readdir(join(project, '.designcanvas'))).sort()).toEqual(['project.json', 'tasks', 'trash']);
});

it('applies node transactions to canonical input without including unrelated artboards in context', async () => {
  const { cli } = await fixture(); await cli(['init']);
  const taskId = (await cli(['task', 'create'], { schemaVersion: 1, name: 'Patch' })).envelope.data.taskId;
  const canonical = importArtboardHtml(artboard());
  const variant = await cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 0, artboards: [canonical] });
  expect(variant.exitCode).toBe(0);
  const nodeId = canonical.nodes[1]!.id;
  const result = await cli(['transaction', 'apply'], { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'node.patch', artboardId: canonical.id, nodeId, path: ['style', 'color'], value: 'red' }] });
  expect(result.envelope.data.revision).toBe(2);
  const context = await cli(['context'], { schemaVersion: 1, taskId, artboardId: canonical.id, nodeId, taskRevision: 2 });
  expect(context.envelope.data.node.component.style.color).toBe('red');
  const conflict = await cli(['transaction', 'apply'], { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'node.patch', artboardId: canonical.id, nodeId, path: ['style', 'color'], value: 'blue' }] });
  expect(conflict.envelope.error).toMatchObject({ code: 'REVISION_CONFLICT', details: { currentRevision: 2, paths: [`artboards/${canonical.id}/nodes/${nodeId}/style/color`] } });
});

it('validates every read command schema and keeps project initialization explicit', async () => {
  const { cli } = await fixture();
  expect((await cli(['task', 'list'])).envelope.error.code).toBe('PROJECT_NOT_INITIALIZED');
  expect((await cli(['init'], { schemaVersion: 1 })).exitCode).toBe(0);
  const taskId = (await cli(['task', 'create'], { schemaVersion: 1, name: 'Read' })).envelope.data.taskId;
  for (const command of [['task', 'show'], ['brief', 'show'], ['variant', 'list'], ['artboard', 'list'], ['snapshot', 'list']]) {
    const result = await cli(command, { schemaVersion: 1, taskId, annotationBody: 'Never accepted' });
    expect(result.envelope.error.code).toBe('INVALID_INPUT'); expect(result.exitCode).not.toBe(0);
  }
  const badReplacement = await cli(['artboard', 'replace'], { schemaVersion: 1, taskId, baseTaskRevision: 0, artboard: artboard() });
  expect(badReplacement.envelope.error.code).toBe('INVALID_INPUT');
  expect((await cli(['task', 'show'], { schemaVersion: 1, taskId })).envelope.data.taskRevision).toBe(0);
});

it('rejects orphan IDs outside the rendered component tree without returning unrelated private data', async () => {
  const { cli } = await fixture(); await cli(['init']);
  const taskId = (await cli(['task', 'create'], { schemaVersion: 1, name: 'Context boundary' })).envelope.data.taskId;
  const canonical = importArtboardHtml(artboard());
  const assetId = randomUUID(); const configId = randomUUID(); const arbitraryId = randomUUID();
  canonical.nodes.push(...[assetId, configId, arbitraryId].map(id => ({ id, hidden: false, locked: false })));
  canonical.projectData.assets = [{ id: assetId, privatePayload: 'PRIVATE ASSET DATA' }];
  const page = (canonical.projectData.pages as any[])[0]; const wrapper = page.component;
  wrapper.id = arbitraryId;
  const main = wrapper.components[0];
  main.privatePayload = 'PRIVATE COMPONENT EXTENSION';
  main.editorConfiguration = { attributes: { 'data-dc-id': configId }, privatePayload: 'PRIVATE EDITOR CONFIG' };
  const variant = await cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 0, artboards: [canonical] });
  expect(variant.exitCode).toBe(0);
  const projection = await cli(['artboard', 'export-html'], { schemaVersion: 1, taskId, artboardId: canonical.id });
  expect(projection.exitCode).toBe(0); expect(projection.envelope.data.html).toContain('Pay securely');
  expect(projection.stdout).not.toContain('PRIVATE');
  for (const nodeId of [assetId, configId, arbitraryId]) {
    const result = await cli(['context'], { schemaVersion: 1, taskId, artboardId: canonical.id, nodeId });
    expect(result.exitCode).not.toBe(0);
    expect(result.envelope.error.code).toBe('NODE_NOT_FOUND');
    expect(result.stdout).not.toContain('PRIVATE');
  }
  const node = await cli(['context'], { schemaVersion: 1, taskId, artboardId: canonical.id, nodeId: canonical.nodes[0]!.id });
  expect(node.exitCode).toBe(0); expect(node.envelope.data.node.component.tagName).toBe('main');
  expect(node.stdout).toContain('Pay securely'); expect(node.stdout).not.toContain('PRIVATE');
});
