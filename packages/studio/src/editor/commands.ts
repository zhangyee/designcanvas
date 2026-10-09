import type { ArtboardDocumentV1, JsonValue, TransactionV1 } from '@designcanvas/core';
import { groupAvailability } from '../canvas/selection.js';
import { isSafeResourceUrl } from '@designcanvas/core/design-content';
export type Operation = TransactionV1['operations'][number];
export type Component = Record<string, JsonValue>;
export interface Layer { id: string; parentId?: string; depth: number; component: Component; parent: Component; }
export type LayerCommand = { type: 'create'; kind: 'text' | 'shape' | 'container' | 'image'; parentId?: string } | { type: 'delete' | 'duplicate' | 'group' | 'ungroup'; ids: string[] };
export const record = (value: unknown): value is Component => !!value && typeof value === 'object' && !Array.isArray(value);
export function rootComponent(document: ArtboardDocumentV1): Component {
  const pages = document.projectData.pages; const page = Array.isArray(pages) ? pages[0] : undefined;
  if (!record(page) || !record(page.component)) throw new Error('INVALID_COMPONENT_TREE');
  return page.component;
}
export function layers(document: ArtboardDocumentV1): Layer[] {
  const result: Layer[] = [];
  function visit(component: Component, parent: Component, parentId: string | undefined, depth: number) {
    const id = record(component.attributes) ? component.attributes['data-dc-id'] : undefined;
    if (typeof id === 'string' && component.type !== 'textnode') result.push({ id, ...(parentId ? { parentId } : {}), depth, component, parent });
    if (Array.isArray(component.components)) for (const child of component.components) if (record(child)) visit(child, component, typeof id === 'string' ? id : parentId, depth + (typeof id === 'string' ? 1 : 0));
  }
  const root = rootComponent(document); visit(root, root, undefined, 0); return result;
}
function children(component: Component): JsonValue[] { if (!Array.isArray(component.components)) component.components = []; return component.components; }
export function assertEditable(document: ArtboardDocumentV1, ids: string[], unlocking = false) {
  const all = layers(document);
  for (const id of ids) {
    const layer = all.find(candidate => candidate.id === id);
    if (!layer) throw new Error('NODE_NOT_FOUND');
    let current: Layer | undefined = layer;
    while (current) {
      if (document.nodes.find(node => node.id === current!.id)?.locked && !(unlocking && current === layer)) throw new Error('LAYER_LOCKED');
      current = all.find(candidate => candidate.id === current!.parentId);
    }
  }
}
export function layerCommand(document: ArtboardDocumentV1, command: LayerCommand): ArtboardDocumentV1 {
  const next = structuredClone(document); const all = layers(next); const root = rootComponent(next);
  const selected = 'ids' in command ? all.filter(layer => command.ids.includes(layer.id)) : [];
  assertEditable(next, selected.map(layer => layer.id));
  if (command.type === 'create') {
    if (command.parentId) assertEditable(next, [command.parentId]);
    const parent = command.parentId ? all.find(layer => layer.id === command.parentId)?.component : root;
    if (!parent || (parent.type !== 'wrapper' && parent === root && !Array.isArray(parent.components))) throw new Error('PARENT_REQUIRED');
    const id = crypto.randomUUID();
    const component: Component = { tagName: command.kind === 'text' ? 'p' : command.kind === 'image' ? 'img' : 'div', attributes: { 'data-dc-id': id, ...(command.kind === 'image' ? { alt: 'Image placeholder' } : {}) }, style: { width: '100px', height: '40px', ...(command.kind === 'shape' ? { 'background-color': '#8ab4f8' } : {}) }, components: command.kind === 'text' ? [{ type: 'textnode', content: 'Text' }] : [] };
    children(parent).push(component); next.nodes.push({ id, locked: false, hidden: false });
  } else if (command.type === 'group') {
    const available = groupAvailability(selected); if (!available.enabled) throw new Error(available.reason);
    const parent = selected[0]!.parent; const list = children(parent); const first = list.indexOf(selected[0]!.component);
    const id = crypto.randomUUID();
    parent.components = list.filter(component => !selected.some(layer => layer.component === component));
    (parent.components as JsonValue[]).splice(first, 0, { tagName: 'div', attributes: { 'data-dc-id': id }, style: { position: 'relative' }, components: selected.map(layer => layer.component) });
    next.nodes.push({ id, locked: false, hidden: false, semanticRole: 'group' });
  } else {
    // Skip descendants when their ancestor is selected, so copy/delete never runs twice.
    const top = selected.filter(layer => { let parentId = layer.parentId; while (parentId) { if (selected.some(item => item.id === parentId)) return false; parentId = all.find(item => item.id === parentId)?.parentId; } return true; });
    for (const layer of top) {
      if (layer.component === root) throw new Error('ROOT_OPERATION_UNSUPPORTED');
      const list = children(layer.parent); const index = list.indexOf(layer.component);
      if (command.type === 'delete') list.splice(index, 1);
      if (command.type === 'ungroup') list.splice(index, 1, ...children(layer.component));
      if (command.type === 'duplicate') {
        const copy = structuredClone(layer.component);
        const reidentify = (component: Component) => {
          if (record(component.attributes) && typeof component.attributes['data-dc-id'] === 'string') {
            const previous = component.attributes['data-dc-id']; const id = crypto.randomUUID(); component.attributes['data-dc-id'] = id;
            // HTML ids are not stable identity; remove copies to avoid duplicate CSS/DOM targets.
            delete component.attributes.id;
            next.nodes.push({ ...(next.nodes.find(node => node.id === previous) ?? { locked: false, hidden: false }), id });
          }
          if (Array.isArray(component.components)) for (const child of component.components) if (record(child)) reidentify(child);
        };
        reidentify(copy); list.splice(index + 1, 0, copy);
      }
    }
  }
  const kept = new Set(layers(next).map(layer => layer.id));
  next.nodes = next.nodes.filter(node => kept.has(node.id)); next.interactions = next.interactions.filter(link => kept.has(link.triggerNodeId));
  if (next.nodes.length > 3000) throw new Error('LAYER_LIMIT');
  return next;
}
export function patchProperties(document: ArtboardDocumentV1, ids: string[], path: string[], value: JsonValue): Operation[] {
  assertEditable(document, ids, path[0] === 'locked' && value === false);
  return ids.map(nodeId => ({ type: 'node.patch', artboardId: document.id, nodeId, path, value }));
}
export interface LayerClipboard { components: Component[]; nodes: ArtboardDocumentV1['nodes'] }
export function copyLayers(document: ArtboardDocumentV1, ids: string[]): LayerClipboard {
  const all = layers(document); const selected = all.filter(layer => ids.includes(layer.id));
  const top = selected.filter(layer => { let parentId = layer.parentId; while (parentId) { if (ids.includes(parentId)) return false; parentId = all.find(parent => parent.id === parentId)?.parentId; } return true; });
  return structuredClone({ components: top.map(layer => layer.component), nodes: document.nodes });
}
export function pasteLayers(document: ArtboardDocumentV1, clipboard: LayerClipboard, parentId?: string): ArtboardDocumentV1 {
  const next = structuredClone(document); if (parentId) assertEditable(next, [parentId]);
  const target = parentId ? layers(next).find(layer => layer.id === parentId)?.component : rootComponent(next);
  if (!target) throw new Error('PARENT_REQUIRED');
  const components = structuredClone(clipboard.components);
  function identify(component: Component) {
    if (record(component.attributes) && typeof component.attributes['data-dc-id'] === 'string') {
      const previous = component.attributes['data-dc-id']; const id = crypto.randomUUID(); component.attributes['data-dc-id'] = id; delete component.attributes.id;
      next.nodes.push({ ...(clipboard.nodes.find(node => node.id === previous) ?? { hidden: false }), id, locked: false });
    }
    if (Array.isArray(component.components)) for (const child of component.components) if (record(child)) identify(child);
  }
  components.forEach(identify); children(target).push(...components);
  if (next.nodes.length > 3000) throw new Error('LAYER_LIMIT'); return next;
}
export function moveArtboard(document: ArtboardDocumentV1, x: number, y: number): ArtboardDocumentV1 {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('INVALID_COORDINATES');
  return { ...structuredClone(document), projectData: { ...structuredClone(document.projectData), dcCanvas: { x, y } } };
}
export function replaceText(document: ArtboardDocumentV1, ids: string[], text: string): ArtboardDocumentV1 {
  assertEditable(document, ids); const next = structuredClone(document);
  for (const id of ids) {
    const target = layers(next).find(layer => layer.id === id); if (!target) continue;
    target.component.components = [{ type: 'textnode', content: text }]; delete target.component.content;
  }
  const remaining = new Set(layers(next).map(layer => layer.id)); next.nodes = next.nodes.filter(node => remaining.has(node.id)); next.interactions = next.interactions.filter(link => remaining.has(link.triggerNodeId)); return next;
}
export function replaceImage(document: ArtboardDocumentV1, ids: string[], source: string): ArtboardDocumentV1 {
  if (!isSafeResourceUrl(source)) throw new Error('LOCAL_ASSET_REQUIRED');
  assertEditable(document, ids); const next = structuredClone(document);
  for (const id of ids) { const target = layers(next).find(layer => layer.id === id)!; const attributes = record(target.component.attributes) ? target.component.attributes : {}; target.component.attributes = { ...attributes, src: source }; delete target.component.src; }
  return next;
}
