import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { layers, rootComponent, record, patchProperties, assertEditable } from './commands.js';
import type { Component, Operation } from './commands.js';
export type LayoutMode = 'Free' | 'Row' | 'Column' | 'Grid';
export interface AlignmentContext {
  mode: LayoutMode;
  reverse?: boolean;
  crossReverse?: boolean;
  inlineReverse?: boolean;
  geometry: Record<string, { x: number; y: number; width: number; height: number; left: number; top: number; position: string }>;
}
export function layoutMode(component: Component): LayoutMode {
  const style = record(component.style) ? component.style : {};
  return style.display === 'grid' ? 'Grid' : style.display === 'flex' ? style['flex-direction'] === 'column' ? 'Column' : 'Row' : 'Free';
}
export function setLayout(document: ArtboardDocumentV1, id: string | undefined, mode: LayoutMode) {
  if (id) assertEditable(document, [id]);
  const next = structuredClone(document); const target = id ? layers(next).find(layer => layer.id === id)?.component : rootComponent(next);
  if (!target) throw new Error('NODE_NOT_FOUND');
  const style = record(target.style) ? target.style : {}; target.style = style;
  style.display = mode === 'Grid' ? 'grid' : mode === 'Free' ? 'block' : 'flex';
  style['flex-direction'] = mode === 'Column' ? 'column' : 'row'; style.position = 'relative';
  if (mode === 'Grid') style['grid-template-columns'] = 'repeat(3, minmax(0, 1fr))';
  if (mode !== 'Free' && Array.isArray(target.components)) for (const child of target.components) if (record(child) && record(child.style)) for (const property of ['position', 'left', 'top', 'right', 'bottom']) delete child.style[property];
  return next;
}
export function endDrag(document: ArtboardDocumentV1, id: string, delta: { x: number; y: number; index?: number; row?: number; column?: number; rowSpan?: number; columnSpan?: number; mode?: LayoutMode; origin?: { x: number; y: number } }): Operation[] {
  assertEditable(document, [id]);
  const layer = layers(document).find(item => item.id === id)!; const mode = delta.mode ?? layoutMode(layer.parent);
  const patch = (property: string, value: string) => patchProperties(document, [id], ['style', property], value);
  if (mode === 'Free') {
    const style = record(layer.component.style) ? layer.component.style : {};
    return [...patch('position', 'absolute'), ...patch('left', `${(delta.origin?.x ?? (parseFloat(String(style.left)) || 0)) + delta.x}px`), ...patch('top', `${(delta.origin?.y ?? (parseFloat(String(style.top)) || 0)) + delta.y}px`)];
  }
  if (mode === 'Grid') return [...patch('grid-column', `${Math.max(1, delta.column ?? 1)}${delta.columnSpan && delta.columnSpan > 1 ? ` / span ${delta.columnSpan}` : ''}`), ...patch('grid-row', `${Math.max(1, delta.row ?? 1)}${delta.rowSpan && delta.rowSpan > 1 ? ` / span ${delta.rowSpan}` : ''}`)];
  const next = structuredClone(document); const target = layers(next).find(item => item.id === id)!;
  const list = target.parent.components;
  if (!Array.isArray(list)) throw new Error('INVALID_COMPONENT_TREE');
  const from = list.indexOf(target.component); list.splice(from, 1);
  list.splice(Math.max(0, Math.min(list.length, delta.index ?? from + (mode === 'Row' ? Math.sign(delta.x) : Math.sign(delta.y)))), 0, target.component);
  return [{ type: 'artboard.replace', artboard: next }];
}
export function alignLayers(document: ArtboardDocumentV1, ids: string[], alignment: 'left' | 'right' | 'top' | 'bottom' | 'center' | 'distribute', context?: AlignmentContext): Operation[] {
  assertEditable(document, ids); const selected = layers(document).filter(layer => ids.includes(layer.id));
  if (selected.length < 2) return [];
  if (new Set(selected.map(layer => layer.parent)).size !== 1) throw new Error('SAME_PARENT_REQUIRED');
  const parent = selected[0]!.parent;
  const mode = context?.mode ?? layoutMode(parent);
  if (mode !== 'Free') {
    const next = structuredClone(document); const target = layers(next).find(layer => layer.id === ids[0])!.parent;
    const style = record(target.style) ? target.style : {}; target.style = style;
    const vertical = alignment === 'top' || alignment === 'bottom';
    const main = mode === 'Row' ? !vertical : vertical;
    let end = alignment === 'bottom' || alignment === 'right';
    if ((main && context?.reverse) || (!main && mode === 'Column' && context?.crossReverse)) end = !end;
    if (mode === 'Grid' && !vertical && context?.inlineReverse) end = !end;
    const property = mode === 'Grid' ? alignment === 'distribute' ? 'justify-content' : vertical ? 'align-items' : 'justify-items' : alignment === 'distribute' || main ? 'justify-content' : 'align-items';
    style[property] = alignment === 'distribute' ? 'space-between' : alignment === 'center' ? 'center' : mode === 'Grid' ? end ? 'end' : 'start' : end ? 'flex-end' : 'flex-start';
    return [{ type: 'artboard.replace', artboard: next }];
  }
  const vertical = alignment === 'top' || alignment === 'bottom'; const coordinate = vertical ? 'top' : 'left'; const dimension = vertical ? 'height' : 'width';
  const geometry = selected.map(layer => { const style = record(layer.component.style) ? layer.component.style : {}; const box = context?.geometry[layer.id]; return { id: layer.id, position: box ? vertical ? box.y : box.x : parseFloat(String(style[coordinate])) || 0, size: box ? box[dimension] : parseFloat(String(style[dimension])) || 0, box }; }).sort((a, b) => a.position - b.position);
  const min = Math.min(...geometry.map(item => item.position)); const max = Math.max(...geometry.map(item => item.position + item.size));
  const gap = (max - min - geometry.reduce((sum, item) => sum + item.size, 0)) / (geometry.length - 1); let cursor = min;
  return geometry.flatMap(item => {
    const value = alignment === 'distribute' ? cursor : alignment === 'right' || alignment === 'bottom' ? max - item.size : alignment === 'center' ? (min + max - item.size) / 2 : min; cursor += item.size + gap;
    const offset = item.box ? item.box[coordinate] + value - item.position : value;
    return [...(item.box?.position === 'static' ? patchProperties(document, [item.id], ['style', 'position'], 'relative') : []), ...patchProperties(document, [item.id], ['style', coordinate], `${offset}px`)];
  });
}
