import { readFile, unlink, writeFile, stat, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { generate, parse as parseCss } from 'css-tree';
import * as core from '../src/index.js';
import { goldenArtboard, goldenProjectionLiteral } from './fixtures/golden-artboards.js';
import { setup, readDocument, document } from './transaction-fixture.js';
import { child } from './transaction-process.js';
import { elements } from './html-fixture.js';

it('matches a hand-authored byte golden with exact decimals, CSS variables, states, grid and metadata', () => {
  expect(core.projectArtboard(goldenArtboard)).toBe(goldenProjectionLiteral);
  expect(core.projectArtboard(structuredClone(goldenArtboard))).toBe(goldenProjectionLiteral);
  const shuffled = structuredClone(goldenArtboard);
  const root = (shuffled.projectData.pages as { component: Record<string, unknown> }[])[0]!.component;
  root.style = { display: 'grid', '--accent': '#123456', gap: '7.375px' };
  expect(core.projectArtboard(shuffled)).toBe(goldenProjectionLiteral);
});
it('retains cascade order, pseudo states and conditional CSS across HTML round trips', () => {
  const html = '<style>:root{--gap:7.375px}.x{color:red}.x{color:blue}.x:hover{gap:var(--gap)}.x:focus{outline:1.25px solid}.x:active{opacity:.375}.x:disabled{color:gray}@media(min-width:390.125px){.x{display:grid;gap:3.125px}}</style><button class="x" disabled>Save</button>';
  const imported = core.importArtboardHtml({ html, name: 'States', semanticSlot: 'states', width: 390.125, height: 800 });
  const output = core.projectArtboard(imported);
  expect(output).toContain('.x{color:red}.x{color:blue}');
  for (const state of ['hover', 'focus', 'active', 'disabled']) expect(output).toContain(`.x:${state}`);
  expect(output).toContain('@media (min-width:390.125px){.x{display:grid;gap:3.125px}}');
});
it('projects GrapesJS serialized compound selectors, classes, image sources and important values', () => {
  const input = structuredClone(goldenArtboard);
  input.projectData.pages = [{ component: { type: 'image', attributes: { 'data-dc-id': input.nodes[0]!.id }, src: `/assets/${'a'.repeat(64)}`, classes: ['hero', { name: 'selected' }], style: {} } }];
  input.projectData.styles = [{ selectors: ['hero', 'selected'], state: 'focus', selectorsAdd: 'img:disabled', style: { color: 'red', gap: '7.375px' }, important: ['color'] }, { selectors: [{ name: 'image', type: 2 }], style: { opacity: '.375' } }];
  const html = core.projectArtboard(input);
  expect(html).toContain('.hero.selected:focus,img:disabled{color:red!important;gap:7.375px}');
  expect(html).toContain('#image{opacity:.375}');
  expect(html).toContain(`class="hero selected"`); expect(html).toContain(`src="/assets/${'a'.repeat(64)}"`);
});
it('preserves editable wrapper styling and stable wrapper identity', () => {
  const input = structuredClone(goldenArtboard);
  input.projectData.pages = [{ component: { type: 'wrapper', attributes: { 'data-dc-id': input.nodes[0]!.id, class: 'canvas' }, style: { 'background-color': '#123456', padding: '7.375px' }, components: [{ type: 'textnode', content: 'Wrapper' }] } }];
  const html = core.projectArtboard(input);
  expect(html).toContain('background-color:#123456;padding:7.375px');
  expect(html).toContain(`data-dc-id="${input.nodes[0]!.id}"`);
  const imported = core.importArtboardHtml({ html, id: input.id, name: input.name, semanticSlot: input.semanticSlot, width: input.width, height: input.height, taskRevision: 7, artboardRevision: 3 });
  expect(imported.nodes).toEqual(input.nodes);
  expect(core.projectArtboard(imported)).toBe(html);
});
it('writes default projections for changed artboards only and serves current canonical bytes', async () => {
  const { project, taskId, artboard, variantId, patch } = await setup();
  const other = document();
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.create', variantId, artboard: other }] });
  const path = join(core.openTask(project, taskId).root, 'projections', `${other.id}.dc.html`);
  const before = await stat(path);
  await core.applyTransaction(project, patch(2, 'color', 'red'));
  expect((await stat(path)).mtimeMs).toBe(before.mtimeMs);
  expect(await core.ensureArtboardProjection(project, taskId, artboard.id)).toContain('color:red');
  expect(await core.ensureArtboardProjection(project, taskId, artboard.id)).toContain('data-dc-task-revision="3"');
});
it.each(['after-object-write', 'before-manifest-rename'] as const)('repairs an ahead cache after %s before returning it', async failAt => {
  const { project, taskId, artboard, patch } = await setup();
  await expect(core.applyTransaction(project, patch(1, 'color', 'red'), { failAt })).rejects.toThrow();
  const path = join(core.openTask(project, taskId).root, 'projections', `${artboard.id}.dc.html`);
  expect(await readFile(path, 'utf8')).toContain('data-dc-task-revision="2"');
  const output = await core.ensureArtboardProjection(project, taskId, artboard.id);
  expect(output).toContain('data-dc-task-revision="1"'); expect(output).toContain('color:black');
  expect(await readFile(path, 'utf8')).toBe(output);
  expect((await readDocument(project, taskId)).taskRevision).toBe(1);
});
it('repairs missing, corrupted and forged matching-revision caches; refuses deleted artboards', async () => {
  const { project, taskId, artboard } = await setup();
  const path = join(core.openTask(project, taskId).root, 'projections', `${artboard.id}.dc.html`);
  await unlink(path);
  const current = await core.ensureArtboardProjection(project, taskId, artboard.id);
  await writeFile(path, current.replace('color:black', 'color:red'));
  expect(await core.ensureArtboardProjection(project, taskId, artboard.id)).toBe(current);
  await writeFile(path, '<script>alert(1)</script>');
  expect(await core.ensureArtboardProjection(project, taskId, artboard.id)).toBe(current);
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.delete', artboardId: artboard.id }] });
  await expect(core.ensureArtboardProjection(project, taskId, artboard.id)).rejects.toMatchObject({ code: 'ARTBOARD_NOT_FOUND' });
  await expect(core.ensureArtboardProjection(project, taskId, randomUUID())).rejects.toMatchObject({ code: 'ARTBOARD_NOT_FOUND' });
});
it('recovers an ahead projection after a real SIGKILL before manifest rename', async () => {
  const { project, taskId, artboard, patch } = await setup();
  const worker = child(project, `await core.applyTransaction(project, ${JSON.stringify(patch(1, 'color', 'red'))}, { onCommitPhase(phase) { if(phase === 'before-manifest-rename') process.kill(process.pid, 'SIGKILL'); } });`);
  expect((await worker.exited).signal).toBe('SIGKILL');
  const output = await core.ensureArtboardProjection(project, taskId, artboard.id);
  expect(output).toContain('color:black'); expect(output).toContain('data-dc-task-revision="1"');
});
it('waits for an in-flight manifest commit before returning a current projection', async () => {
  const { project, taskId, artboard, patch } = await setup();
  const writer = child(project, `await core.applyTransaction(project, ${JSON.stringify(patch(1, 'color', 'red'))}, { async onCommitPhase(phase) { if(phase === 'before-manifest-rename') { process.send('held'); await new Promise(resolve => process.once('message', resolve)); } } }); process.disconnect();`);
  await once(writer.process, 'message');
  const reader = child(project, `process.send('reading'); console.log(await core.ensureArtboardProjection(project, ${JSON.stringify(taskId)}, ${JSON.stringify(artboard.id)})); process.disconnect();`);
  await once(reader.process, 'message');
  writer.process.send('release');
  expect((await writer.exited).code).toBe(0);
  const result = await reader.exited;
  expect(result.code).toBe(0); expect(result.stdout).toContain('color:red'); expect(result.stdout).toContain('data-dc-task-revision="2"');
});
it('refuses unsafe custom projection hooks before canonical commit', async () => {
  const { project, taskId, patch } = await setup();
  await expect(core.applyTransaction(project, patch(1, 'color', 'red'), { projectArtboard: () => '<script>alert(1)</script>' })).rejects.toMatchObject({ code: 'INVALID_PROJECTION' });
  expect((await core.readTask(project, taskId)).taskRevision).toBe(1);
});
it('keeps an imported declaration-order record consistent with subsequent style patches', async () => {
  const { project, taskId, artboard } = await setup();
  const imported = core.importArtboardHtml({ html: '<div style="margin:0;margin-left:7.375px;margin:2px">Edit</div>', id: artboard.id, name: 'Edit', semanticSlot: 'edit', width: 800, height: 600 });
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: imported }] });
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 2, operations: [{ type: 'node.patch', artboardId: artboard.id, nodeId: imported.nodes[0]!.id, path: ['style', 'margin-left'], value: '9.125px' }] });
  expect(await core.ensureArtboardProjection(project, taskId, artboard.id)).toContain('margin:0;margin:2px;margin-left:9.125px');
});
it.each(['read', 'commit'])('recreates a missing cache directory on %s and rejects cache symlink escapes', async operation => {
  const { project, taskId, artboard, patch } = await setup();
  const directory = join(core.openTask(project, taskId).root, 'projections');
  await rm(directory, { recursive: true });
  if (operation === 'commit') await core.applyTransaction(project, patch(1, 'color', 'red'));
  const html = await core.ensureArtboardProjection(project, taskId, artboard.id);
  const path = join(directory, `${artboard.id}.dc.html`);
  expect(await readFile(path, 'utf8')).toBe(html);
  const manifestPath = join(core.openTask(project, taskId).root, 'task.json');
  const before = await readFile(manifestPath, 'utf8');
  await unlink(path); await symlink(manifestPath, path);
  await expect(core.ensureArtboardProjection(project, taskId, artboard.id)).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
  expect(await readFile(manifestPath, 'utf8')).toBe(before);
});
it.each(['div', 'body'])('canonical hidden metadata overrides inline important display on %s without losing editable layout', tag => {
  const imported = core.importArtboardHtml({ html: `<${tag} data-dc-id="${goldenArtboard.nodes[0]!.id}" data-dc-hidden="true" style="display:grid!important;gap:7.375px">Hidden</${tag}>`, name: 'Hidden', semanticSlot: 'hidden', width: 800, height: 600 });
  const before = structuredClone(imported);
  const projected = core.projectArtboard(imported);
  const node = elements(projected).find(element => element.attrs.some(attribute => attribute.name === 'data-dc-id' && attribute.value === imported.nodes[0]!.id))!;
  const declarations = parseCss(node.attrs.find(attribute => attribute.name === 'style')!.value, { context: 'declarationList' });
  if (declarations.type !== 'DeclarationList') throw new Error('Expected a declaration list');
  expect(declarations.children.toArray().filter(item => item.type === 'Declaration' && item.property === 'display').map(item => generate(item))).toEqual(['display:grid!important', 'display:none!important']);
  expect(imported).toEqual(before);
  const restored = core.importArtboardHtml({ html: projected, id: imported.id, name: 'Hidden', semanticSlot: 'hidden', width: 800, height: 600 });
  expect(restored.projectData).toEqual(imported.projectData);
  expect(restored.nodes).toEqual(imported.nodes);
  restored.nodes[0]!.hidden = false;
  const visible = core.projectArtboard(restored);
  expect(visible).toContain('display:grid!important;gap:7.375px');
  expect(visible).not.toContain('display:none!important');
});
it('preserves declaration precedence in legacy component maps and serialized rule maps', () => {
  const input = structuredClone(goldenArtboard);
  const style = { 'place-items': 'center', 'align-items': 'start', top: '10px', inset: '0', columns: '2', 'column-count': '3', 'margin-inline-start': '12.375px', 'margin-left': '3.125px', 'overflow-wrap': 'anywhere', 'word-wrap': 'normal' };
  input.projectData.pages = [{ component: { tagName: 'div', attributes: { 'data-dc-id': input.nodes[0]!.id }, style, components: [] } }];
  input.projectData.styles = [{ selectors: ['layout'], style }];
  const output = core.projectArtboard(input);
  const expected = 'place-items:center;align-items:start;top:10px;inset:0;columns:2;column-count:3;margin-inline-start:12.375px;margin-left:3.125px;overflow-wrap:anywhere;word-wrap:normal';
  expect(elements(output).find(element => element.tagName === 'div')!.attrs.find(attribute => attribute.name === 'style')!.value).toBe(expected);
  expect(output).toContain(`.layout{${expected}}`);
});
it('restores an absent editable style map after removing generated hidden CSS', () => {
  const imported = core.importArtboardHtml({ html: '<div data-dc-hidden="true">Hidden</div>', name: 'Hidden', semanticSlot: 'hidden', width: 800, height: 600 });
  const restored = core.importArtboardHtml({ html: core.projectArtboard(imported), id: imported.id, name: 'Hidden', semanticSlot: 'hidden', width: 800, height: 600 });
  expect(restored.projectData).toEqual(imported.projectData);
});
