import { randomUUID } from 'node:crypto';
import * as core from '../src/index.js';
import { fixture } from './storage-fixture.js';

export function document(id = randomUUID(), nodeId = randomUUID()): core.ArtboardDocumentV1 {
  return { schemaVersion: 1, id, taskRevision: 0, artboardRevision: 0, name: 'Page', semanticSlot: 'page', width: 800, height: 600, projectData: { pages: [{ component: { attributes: { 'data-dc-id': nodeId }, style: { color: 'black', padding: '0px' }, components: [] } }] }, nodes: [{ id: nodeId, locked: false, hidden: false }], interactions: [] };
}
export async function setup() {
  const root = await fixture();
  const project = await core.initializeProject(root, { runtimeRoot: `${root}/runtime` });
  const task = await core.createTask(project, { name: 'Test' });
  const artboard = document();
  const variantId = randomUUID();
  await core.applyTransaction(project, { schemaVersion: 1, taskId: task.taskId, baseTaskRevision: 0, operations: [{ type: 'variant.create', variantId, artboards: [artboard] }] });
  const patch = (baseTaskRevision: number, property: string, value: string): core.TransactionV1 => ({ schemaVersion: 1, taskId: task.taskId, baseTaskRevision, operations: [{ type: 'node.patch', artboardId: artboard.id, nodeId: artboard.nodes[0]!.id, path: ['style', property], value }] });
  return { root, project, taskId: task.taskId, artboard, variantId, patch };
}
export async function readDocument(project: core.ProjectContext, taskId: string): Promise<core.ArtboardDocumentV1> {
  const manifest = await core.readTask(project, taskId);
  return core.ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await core.getObject(core.openTask(project, taskId), manifest.variants[0]!.artboards[0]!.object)).toString()));
}
