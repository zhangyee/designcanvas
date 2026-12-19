import type { ArtboardDocumentV1, JsonValue, TransactionV1 } from '@designcanvas/core';
import { canvasArtboardPlacement } from '@designcanvas/core/canvas-layout';
import { groupAvailability } from '../canvas/selection.js';
import { isSafeResourceUrl, stylesheetFromProject, remapDesignCss, sanitizeDesignHtml, styleFromRecord } from '@designcanvas/core/design-content';
import type { CopiedSelectorIdentity } from '@designcanvas/core/design-content';
export type Operation = TransactionV1['operations'][number];
export type Component = Record<string, JsonValue>;
export interface Layer { id: string; parentId?: string; depth: number; component: Component; parent: Component; }
export interface UngroupGeometry { x: number; y: number; width: number; height: number; scaleX: number; scaleY: number }
export type LayerCommand = { type: 'create'; kind: 'text' | 'shape' | 'container' | 'image'; parentId?: string } | { type: 'delete' | 'duplicate' | 'group' | 'ungroup'; ids: string[]; geometry?: Record<string, UngroupGeometry> };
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
export function layerCommand(document: ArtboardDocumentV1, command: LayerCommand, context?: LayerClipboard): ArtboardDocumentV1 {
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
      if (command.type === 'ungroup') {
        for (const child of children(layer.component)) if (record(child) && record(child.attributes)) {
          const id = String(child.attributes['data-dc-id']); const geometry = command.geometry?.[id];
          if (geometry) {
            child.style = { ...(record(child.style) ? child.style : {}), position: 'absolute', left: `${geometry.x}px`, top: `${geometry.y}px`, width: `${geometry.width}px`, height: `${geometry.height}px`, margin: '0', 'box-sizing': 'border-box', 'transform-origin': '0 0', transform: `scale(${geometry.scaleX},${geometry.scaleY})` };
          }
        }
        list.splice(index, 1, ...children(layer.component));
      }
      if (command.type === 'duplicate') {
        const source = copyLayers(document, [layer.id]);
        const contextual = context?.components.find(component => record(component.attributes) && component.attributes['data-dc-id'] === layer.id);
        const copy = cloneContent({ ...source, ...(contextual ? { components: [contextual] } : {}), ...(context?.inherited ? { inherited: context.inherited } : {}), ...(context?.contextCss !== undefined ? { css: context.contextCss } : {}) }, true);
        next.nodes.push(...copy.nodes); next.interactions.push(...copy.interactions);
        next.projectData.styles = stylesheetFromProject(next.projectData.styles) + copy.css;
        list.splice(index + 1, 0, ...copy.components);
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
export interface LayerClipboard { components: Component[]; nodes: ArtboardDocumentV1['nodes']; css?: string; contextCss?: string; inherited?: Record<string, Record<string, string>>; interactions?: ArtboardDocumentV1['interactions'] }
export function copyLayers(document: ArtboardDocumentV1, ids: string[]): LayerClipboard {
  const all = layers(document); const selected = all.filter(layer => ids.includes(layer.id));
  const top = selected.filter(layer => { let parentId = layer.parentId; while (parentId) { if (ids.includes(parentId)) return false; parentId = all.find(parent => parent.id === parentId)?.parentId; } return true; });
  return structuredClone({ components: top.map(layer => layer.component), nodes: document.nodes, css: stylesheetFromProject(document.projectData.styles), interactions: document.interactions });
}
function cloneContent(clipboard: LayerClipboard, preserveLocks = false, scoped = true) {
  const components = structuredClone(clipboard.components); const stableIds: Record<string, string> = {}; const ids: Record<string, string> = {}; const classes: Record<string, string> = {};
  const identities: CopiedSelectorIdentity[] = [];
  const visit = (component: Component, fn: (component: Component) => void) => { fn(component); if (Array.isArray(component.components)) for (const child of component.components) if (record(child)) visit(child, fn); };
  const renameClass = (name: string) => classes[name] ??= `dc-${crypto.randomUUID()}`;
  for (const root of components) visit(root, component => {
    if (component.type === 'textnode') return;
    const before: CopiedSelectorIdentity['before'] = {};
    if (record(component.attributes)) { if (typeof component.attributes.id === 'string') before.id = component.attributes.id; if (typeof component.attributes.class === 'string') before.class = component.attributes.class; }
    if (Array.isArray(component.classes)) before.class = component.classes.map(value => typeof value === 'string' ? value : record(value) ? String(value.name ?? '') : '').join(' ');
    if (typeof component.content === 'string' && component.content) { component.components = [...sanitizeDesignHtml(component.content).components as unknown as Component[], ...children(component)]; delete component.content; }
    if (record(component.attributes)) {
      const attrs = component.attributes;
      if (typeof attrs['data-dc-id'] === 'string') attrs['data-dc-id'] = stableIds[attrs['data-dc-id']] ??= crypto.randomUUID();
      if (typeof attrs.id === 'string') attrs.id = ids[attrs.id] ??= `dc-${crypto.randomUUID()}`;
      if (typeof attrs.class === 'string') attrs.class = attrs.class.split(/\s+/).filter(Boolean).map(renameClass).join(' ');
    }
    if (Array.isArray(component.classes)) component.classes = component.classes.map(value => typeof value === 'string' ? renameClass(value) : record(value) && typeof value.name === 'string' ? { ...value, name: renameClass(value.name) } : value);
    const after: CopiedSelectorIdentity['after'] = {};
    if (before.id) after.id = ids[before.id]!;
    if (before.class !== undefined) after.class = before.class.split(/\s+/).filter(Boolean).map(renameClass).join(' ');
    const stableId = record(component.attributes) ? component.attributes['data-dc-id'] : undefined;
    identities.push({ before, after, ...(typeof stableId === 'string' ? { stableId } : {}) });
  });
  for (const root of components) visit(root, component => {
    for (const values of [component.attributes, component.style]) if (record(values)) for (const [key, value] of Object.entries(values)) if (typeof value === 'string') {
      values[key] = value.replace(/url\(#([^)]*)\)/g, (match, id: string) => ids[id] ? `url(#${ids[id]})` : match);
      if ((key === 'href' && value.startsWith('#')) || key === 'for') { const old = key === 'href' ? value.slice(1) : value; if (ids[old]) values[key] = `${key === 'href' ? '#' : ''}${ids[old]}`; }
    }
  });
  const nodes = Object.entries(stableIds).map(([previous, id]) => ({ ...(clipboard.nodes.find(node => node.id === previous) ?? { hidden: false, locked: false }), id, ...(!preserveLocks ? { locked: false } : {}) }));
  const interactions = (clipboard.interactions ?? []).filter(link => stableIds[link.triggerNodeId]).map(link => ({ ...structuredClone(link), triggerNodeId: stableIds[link.triggerNodeId]! }));
  const roots = components.flatMap(component => record(component.attributes) && typeof component.attributes['data-dc-id'] === 'string' ? [component.attributes['data-dc-id']] : []);
  const defaults = Object.entries(clipboard.inherited ?? {}).filter(([id]) => stableIds[id]).map(([id, style]) => `:where([data-dc-id="${id}"]){${styleFromRecord(style)}}`).join('');
  return { components, nodes, interactions, css: remapDesignCss(defaults + (clipboard.css ?? ''), ids, classes, stableIds, scoped, roots, identities, !!clipboard.inherited) };
}
export function duplicateArtboard(document: ArtboardDocumentV1): ArtboardDocumentV1 {
  const next = structuredClone(document); const copied = cloneContent({ ...copyLayers(document, []), components: [rootComponent(document)] }, true, false);
  next.id = crypto.randomUUID(); next.name += ' copy'; next.nodes = copied.nodes; next.interactions = copied.interactions.map(link => ({ ...link, action: { ...link.action, targetArtboardId: link.action.targetArtboardId === document.id ? next.id : link.action.targetArtboardId } }));
  next.projectData.pages = [{ component: copied.components[0]! }]; next.projectData.styles = copied.css;
  const { group } = canvasArtboardPlacement(next);
  if (group) next.projectData.dcCanvas = { group };
  else delete next.projectData.dcCanvas;
  return next;
}
export function pasteLayers(document: ArtboardDocumentV1, clipboard: LayerClipboard, parentId?: string): ArtboardDocumentV1 {
  const next = structuredClone(document); if (parentId) assertEditable(next, [parentId]);
  const target = parentId ? layers(next).find(layer => layer.id === parentId)?.component : rootComponent(next);
  if (!target) throw new Error('PARENT_REQUIRED');
  const copied = cloneContent({ ...clipboard, ...(clipboard.contextCss !== undefined ? { css: clipboard.contextCss } : {}) }); next.nodes.push(...copied.nodes); next.interactions.push(...copied.interactions); children(target).push(...copied.components);
  next.projectData.styles = stylesheetFromProject(next.projectData.styles) + copied.css;
  if (next.nodes.length > 3000) throw new Error('LAYER_LIMIT'); return next;
}
export function moveArtboard(document: ArtboardDocumentV1, x: number, y: number): ArtboardDocumentV1 {
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('INVALID_COORDINATES');
  const next = structuredClone(document);
  const home = next.projectData.dcCanvas;
  next.projectData.dcCanvas = { ...(record(home) ? home : {}), x, y };
  return next;
}
export function replaceText(document: ArtboardDocumentV1, ids: string[], text: string): ArtboardDocumentV1 {
  assertEditable(document, ids); const next = structuredClone(document);
  for (const id of ids) {
    const target = layers(next).find(layer => layer.id === id); if (!target) continue;
    target.component.components = [{ type: 'textnode', content: text }]; delete target.component.content;
    if (text.includes('\n')) {
      const style = record(target.component.style) ? target.component.style : {};
      if (!['pre', 'pre-wrap', 'pre-line', 'break-spaces'].includes(String(style['white-space']))) target.component.style = { ...style, 'white-space': 'pre-wrap' };
    }
  }
  const remaining = new Set(layers(next).map(layer => layer.id)); next.nodes = next.nodes.filter(node => remaining.has(node.id)); next.interactions = next.interactions.filter(link => remaining.has(link.triggerNodeId)); return next;
}
export function replaceImage(document: ArtboardDocumentV1, ids: string[], source: string): ArtboardDocumentV1 {
  if (!isSafeResourceUrl(source)) throw new Error('LOCAL_ASSET_REQUIRED');
  assertEditable(document, ids); const next = structuredClone(document);
  for (const id of ids) { const target = layers(next).find(layer => layer.id === id)!; const attributes = record(target.component.attributes) ? target.component.attributes : {}; target.component.attributes = { ...attributes, src: source }; delete target.component.src; }
  return next;
}
