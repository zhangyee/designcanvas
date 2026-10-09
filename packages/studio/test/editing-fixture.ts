import type { ArtboardDocumentV1 } from '@designcanvas/core';
export const ids = ['10000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000003'];
export function board(count = 2): ArtboardDocumentV1 {
  const children = Array.from({ length: count }, (_, i) => ({ tagName: 'div', attributes: { 'data-dc-id': ids[i] ?? crypto.randomUUID() }, style: { left: '0px', top: '0px', width: '100px', height: '40px' }, components: [{ type: 'textnode', content: `Layer ${i + 1}` }] }));
  return { schemaVersion: 1, id: crypto.randomUUID(), name: 'Page', semanticSlot: 'page', width: 800, height: 600, taskRevision: 1, artboardRevision: 1, projectData: { pages: [{ component: { type: 'wrapper', components: children } }] }, nodes: children.map(child => ({ id: child.attributes['data-dc-id']!, hidden: false, locked: false })), interactions: [] };
}
