// @vitest-environment node
import { expect, it } from 'vitest';
import * as core from '../../core/src/index.js';
import { setup, document, readDocument } from '../../core/test/transaction-fixture.js';

it('reports stable inbound source and trigger IDs before deleting a target without committing', async () => {
  const { project, taskId, artboard, variantId } = await setup(); const target = document();
  artboard.interactions = [{ triggerNodeId: artboard.nodes[0]!.id, event: 'click', action: { type: 'navigate', targetArtboardId: target.id } }];
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.create', variantId, artboard: target }, { type: 'artboard.replace', artboard }] });
  await expect(core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 2, operations: [{ type: 'artboard.delete', artboardId: target.id }] })).rejects.toMatchObject({ code: 'ARTBOARD_HAS_INBOUND_LINKS', details: { links: [{ artboardId: artboard.id, triggerNodeId: artboard.nodes[0]!.id }] } });
  expect((await core.readTask(project, taskId)).taskRevision).toBe(2);
  expect((await readDocument(project, taskId)).interactions).toEqual(artboard.interactions);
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
