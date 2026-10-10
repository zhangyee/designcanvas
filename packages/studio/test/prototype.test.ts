// @vitest-environment node
import { expect, it, vi } from 'vitest';
import * as core from '../../core/src/index.js';
import * as sanitizer from '../../core/src/sanitize.js';
import { setup, document, readDocument } from '../../core/test/transaction-fixture.js';

it('reports stable inbound source and trigger IDs before deleting a target without committing', async () => {
  const { project, taskId, artboard, variantId } = await setup(); const target = document();
  artboard.interactions = [{ triggerNodeId: artboard.nodes[0]!.id, event: 'click', action: { type: 'navigate', targetArtboardId: target.id } }];
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.create', variantId, artboard: target }, { type: 'artboard.replace', artboard }] });
  await expect(core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 2, operations: [{ type: 'artboard.delete', artboardId: target.id }] })).rejects.toMatchObject({ code: 'ARTBOARD_HAS_INBOUND_LINKS', details: { links: [{ artboardId: artboard.id, triggerNodeId: artboard.nodes[0]!.id }] } });
  expect((await core.readTask(project, taskId)).taskRevision).toBe(2);
  expect((await readDocument(project, taskId)).interactions).toEqual(artboard.interactions);
});

it('validates a thousand prototype links with one source-survival projection per artboard', async () => {
  const { project, taskId, artboard } = await setup();
  const ids = Array.from({ length: 1000 }, () => crypto.randomUUID());
  const linked: core.ArtboardDocumentV1 = { ...artboard, projectData: { pages: [{ component: { type: 'wrapper', components: ids.map(id => ({ tagName: 'div', attributes: { 'data-dc-id': id }, components: [] })) } }] }, nodes: ids.map(id => ({ id, locked: false, hidden: false })), interactions: ids.map(triggerNodeId => ({ triggerNodeId, event: 'click', action: { type: 'navigate', targetArtboardId: artboard.id } })) };
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: linked }] });
  const projection = vi.spyOn(sanitizer, 'sanitizeDesignHtml');
  try {
    await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 2, operations: [{ type: 'task.rename', name: 'Linked prototype' }] });
    expect(projection).toHaveBeenCalledTimes(1);
    expect((await readDocument(project, taskId)).interactions).toHaveLength(1000);
    expect((await core.readTask(project, taskId)).name).toBe('Linked prototype');
  } finally { projection.mockRestore(); }
}, 20_000);

it('rejects links to filtered or relocated sources even if matching IDs appear in surviving markup', async () => {
  const { project, taskId, artboard } = await setup(); const id = artboard.nodes[0]!.id; const other = crypto.randomUUID();
  for (const component of [
    { type: 'wrapper', components: [{ tagName: 'script', attributes: { 'data-dc-id': id } }, { tagName: 'div', attributes: { 'data-dc-id': other }, content: `<span data-dc-id="${id}">impostor</span>` }] },
    { type: 'wrapper', components: [{ tagName: 'script', components: [{ tagName: 'span', attributes: { 'data-dc-id': id } }] }, { tagName: 'div', attributes: { 'data-dc-id': other }, content: `<span data-dc-id="${id}">impostor</span>` }] },
    { type: 'wrapper', components: [{ tagName: 'table', attributes: { 'data-dc-id': other }, components: [{ tagName: 'div', attributes: { 'data-dc-id': id }, content: 'relocated outside table' }] }] },
  ]) {
    await expect(core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: { ...artboard, projectData: { pages: [{ component }] }, nodes: [...artboard.nodes, { id: other, locked: false, hidden: false }], interactions: [{ triggerNodeId: id, event: 'click', action: { type: 'navigate', targetArtboardId: artboard.id } }] } }] })).rejects.toMatchObject({ code: 'INVALID_INTERACTION_TRIGGER' });
  }
  expect((await core.readTask(project, taskId)).taskRevision).toBe(1);
});

it('rejects stale trigger identities and multiple actions for a click', async () => {
  const { project, taskId, artboard } = await setup();
  const link: core.PrototypeInteractionV1 = { triggerNodeId: crypto.randomUUID(), event: 'click', action: { type: 'navigate', targetArtboardId: artboard.id } };
  const replace = (interactions: core.ArtboardDocumentV1['interactions']) => core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: { ...artboard, interactions } }] });
  await expect(replace([link])).rejects.toMatchObject({ code: 'INVALID_INTERACTION_TRIGGER' });
  link.triggerNodeId = artboard.nodes[0]!.id;
  await expect(replace([link, link])).rejects.toMatchObject({ code: 'DUPLICATE_INTERACTION' });
  expect((await core.readTask(project, taskId)).taskRevision).toBe(1);
});

it('rejects navigation bound to orphan metadata that is not rendered', async () => {
  const { project, taskId, artboard } = await setup(); const orphan = crypto.randomUUID();
  await expect(core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: { ...artboard, nodes: [...artboard.nodes, { id: orphan, locked: false, hidden: false }], interactions: [{ triggerNodeId: orphan, event: 'click', action: { type: 'navigate', targetArtboardId: artboard.id } }] } }] })).rejects.toMatchObject({ code: 'INVALID_INTERACTION_TRIGGER' });
  expect((await core.readTask(project, taskId)).taskRevision).toBe(1);
});
