import { expect, it } from 'vitest';
import { endDrag, setLayout, alignLayers } from '../src/editor/layout.js';
import { layerCommand, layers, patchProperties, copyLayers, pasteLayers, moveArtboard, replaceText, replaceImage, duplicateArtboard } from '../src/editor/commands.js';
import { board, ids } from './editing-fixture.js';
it('deep copies board identities, metadata, self-navigation and CSS references consistently', () => {
  const doc = board(); const layer = layers(doc)[0]!; layer.component.attributes = { 'data-dc-id': layer.id, id: 'hero' };
  doc.projectData.styles = '#hero:hover{color:red}'; doc.interactions = [{ triggerNodeId: layer.id, event: 'click', action: { type: 'navigate', targetArtboardId: doc.id } }];
  doc.projectData.dcCanvas = { x: 120, y: 270, group: 'Overview' };
  const copy = duplicateArtboard(doc); const node = layers(copy)[0]!;
  expect(copy.nodes.map(item => item.id)).not.toContain(layer.id);
  expect(copy.interactions[0]).toMatchObject({ triggerNodeId: node.id, action: { targetArtboardId: copy.id } });
  expect(copy.projectData.styles).toContain(`#${(node.component.attributes as Record<string, string>).id}:hover`);
  expect(copy.projectData.dcCanvas).toEqual({ group: 'Overview' });
  expect(doc.interactions[0]!.triggerNodeId).toBe(layer.id);
});
it('moves pixels in Free but reorders children in Row and Column without absolute positioning', () => {
  const doc = board();
  expect(endDrag(doc, ids[0]!, { x: 40, y: 12 })).toEqual([
    { type: 'node.patch', artboardId: doc.id, nodeId: ids[0], path: ['style', 'position'], value: 'absolute' },
    { type: 'node.patch', artboardId: doc.id, nodeId: ids[0], path: ['style', 'left'], value: '40px' },
    { type: 'node.patch', artboardId: doc.id, nodeId: ids[0], path: ['style', 'top'], value: '12px' },
  ]);
  for (const mode of ['Row', 'Column'] as const) {
    const next = setLayout(doc, undefined, mode);
    const result = endDrag(next, ids[0]!, { x: 40, y: 12, index: 1 })[0]!;
    expect(result.type).toBe('artboard.replace');
    if (result.type === 'artboard.replace') {
      expect(layers(result.artboard).map(layer => layer.id)).toEqual([ids[1], ids[0]]);
      expect(layers(result.artboard)[1]!.component.style).not.toHaveProperty('position');
    }
  }
});
it('changes grid placement and retains the container layout', () => {
  const doc = setLayout(board(), undefined, 'Grid');
  expect(endDrag(doc, ids[0]!, { x: 20, y: 0, column: 2, row: 1 })).toEqual([
    { type: 'node.patch', artboardId: doc.id, nodeId: ids[0], path: ['style', 'grid-column'], value: '2' },
    { type: 'node.patch', artboardId: doc.id, nodeId: ids[0], path: ['style', 'grid-row'], value: '1' },
  ]);
});
it('creates, duplicates with fresh identities, groups, ungroups and deletes layers', () => {
  let doc = layerCommand(board(), { type: 'group', ids: ids.slice(0, 2) });
  expect(doc.nodes).toHaveLength(3);
  const group = layers(doc)[0]!;
  expect(layers(doc).filter(layer => layer.parentId === group.id)).toHaveLength(2);
  doc = layerCommand(doc, { type: 'ungroup', ids: [group.id] });
  expect(doc.nodes).toHaveLength(2);
  doc = layerCommand(doc, { type: 'duplicate', ids: [ids[0]!] });
  expect(new Set(doc.nodes.map(node => node.id)).size).toBe(3);
  doc = layerCommand(doc, { type: 'delete', ids: [ids[0]!] });
  expect(doc.nodes).toHaveLength(2);
  for (const kind of ['text', 'shape', 'container', 'image'] as const) doc = layerCommand(doc, { type: 'create', kind });
  expect(doc.nodes).toHaveLength(6);
  expect(layers(doc).at(-1)!.component.attributes).toMatchObject({ alt: 'Image placeholder' });
});
it('rejects the 3001st layer without changing the supplied document', () => {
  const doc = board(3000);
  expect(() => layerCommand(doc, { type: 'create', kind: 'shape' })).toThrow('LAYER_LIMIT');
  expect(doc.nodes).toHaveLength(3000);
});
it('emits focused property commands and prevents edits to locked selections', () => {
  const doc = board(); doc.nodes[0]!.locked = true;
  expect(() => patchProperties(doc, [ids[0]!], ['style', 'color'], 'red')).toThrow('LAYER_LOCKED');
  expect(patchProperties(doc, [ids[0]!], ['locked'], false)[0]).toMatchObject({ type: 'node.patch', path: ['locked'], value: false });
});
it('copies selected layers into a session clipboard and pastes fresh identities', () => {
  const doc = board(); const clipboard = copyLayers(doc, [ids[0]!]);
  const pasted = pasteLayers(doc, clipboard);
  expect(pasted.nodes).toHaveLength(3); expect(pasted.nodes.at(-1)!.id).not.toBe(ids[0]);
  expect(layers(pasted).at(-1)!.component.components).toEqual([{ type: 'textnode', content: 'Layer 1' }]);
});
it('aligns Free layer geometry and uses flow container alignment', () => {
  const doc = board(); layers(doc)[1]!.component.style = { left: '60px', top: '20px', width: '100px', height: '40px' };
  expect(alignLayers(doc, ids.slice(0, 2), 'left')).toEqual(ids.slice(0, 2).flatMap(nodeId => [
    { type: 'node.patch', artboardId: doc.id, nodeId, path: ['style', 'left'], value: '0px' },
  ]));
  const row = setLayout(doc, undefined, 'Row');
  const operations = alignLayers(row, ids.slice(0, 2), 'distribute');
  expect(operations[0]!.type).toBe('artboard.replace');
});
it('stores artboard coordinates in canonical project data without changing node geometry', () => {
  const doc = board(); doc.projectData.dcCanvas = { x: 100, group: 'Users' };
  const next = moveArtboard(doc, 50, 90);
  expect(next.projectData.dcCanvas).toEqual({ x: 50, y: 90, group: 'Users' });
  expect(next.nodes).toEqual(doc.nodes);
  expect(doc.projectData.dcCanvas).toEqual({ x: 100, group: 'Users' });
});
it('text replacement removes obsolete child identities and image replacement updates the rendered source', () => {
  const doc = layerCommand(board(), { type: 'group', ids: ids.slice(0, 2) }); const group = layers(doc)[0]!.id;
  const text = replaceText(doc, [group], 'New text'); expect(text.nodes.map(node => node.id)).toEqual([group]); expect(layers(text)[0]!.component.components).toEqual([{ type: 'textnode', content: 'New text' }]);
  layers(text)[0]!.component.src = '/assets/' + 'a'.repeat(64);
  const image = replaceImage(text, [group], '/assets/' + 'b'.repeat(64));
  expect(layers(image)[0]!.component).not.toHaveProperty('src'); expect(layers(image)[0]!.component.attributes).toHaveProperty('src', '/assets/' + 'b'.repeat(64));
  expect(() => replaceImage(text, [group], 'https://example.com/image.png')).toThrow('LOCAL_ASSET_REQUIRED');
});
