import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { materializeContextCss, copyRelativeCss, copyRelativeValue, inheritedProperties, styleFromRecord } from '@designcanvas/core/design-content';
import { copyLayers, record } from './commands.js';
import type { Component, LayerClipboard } from './commands.js';
import { boundaryInheritance } from './inheritance-context.js';

/** The active same-origin rendering is authoritative for source CSS inheritance
 * and external selector matches; only data is retained, never DOM references. */
export function captureCopyContext(document: ArtboardDocumentV1, ids: string[], dom: Document): LayerClipboard {
  const clipboard = copyLayers(document, ids); const elements = new Map<string, Element>();
  const collect = (component: Component) => {
    const id = record(component.attributes) ? component.attributes['data-dc-id'] : undefined;
    if (typeof id === 'string') { const element = dom.querySelector(`[data-dc-id="${id}"]`); if (!element) throw new Error('COPY_CONTEXT_UNAVAILABLE'); elements.set(id, element); }
    if (Array.isArray(component.components)) component.components.forEach(child => { if (record(child)) collect(child); });
  };
  clipboard.components.forEach(collect);
  const roots = new Map<string, Element>();
  for (const component of clipboard.components) { const id = record(component.attributes) ? component.attributes['data-dc-id'] : undefined; if (typeof id === 'string') roots.set(id, elements.get(id)!); }
  const inheritance = boundaryInheritance(dom, clipboard.css ?? '', roots);
  clipboard.inherited = inheritance.defaults;
  const rootFontSize = parseFloat(dom.defaultView!.getComputedStyle(dom.documentElement).fontSize);
  const variables = Object.fromEntries([...elements].map(([id, element]) => { const computed = dom.defaultView!.getComputedStyle(element); return [id, Object.fromEntries(Array.from(computed).filter(property => property.startsWith('--')).map(property => [property, computed.getPropertyValue(property)]))]; }));
  for (const style of Object.values(clipboard.inherited)) for (const [property, value] of Object.entries(style)) if (property.startsWith('--')) style[property] = copyRelativeValue(property, value, rootFontSize);
  const expandFont = (value: string): Record<string, string> => { const style = dom.createElement('span').style; style.font = value; return Object.fromEntries([...inheritedProperties].filter(property => property.startsWith('font-') || property === 'line-height').map(property => [property, style.getPropertyValue(property)] as const).filter(([, item]) => item)); };
  const resolveInline = (component: Component) => {
    const id = record(component.attributes) ? component.attributes['data-dc-id'] : undefined;
    const boundary = typeof id === 'string' ? inheritance.inputs[id] : undefined;
    if (record(component.style)) {
      // The browser resolves declaration order, shorthands and priority first.
      // CSS value parsing never receives an !important suffix.
      const native = dom.createElement('span').style;
      native.cssText = styleFromRecord(component.style, Array.isArray(component.dcStyleOrder) ? component.dcStyleOrder as string[] : undefined);
      const style: Record<string, string> = {};
      for (const property of Array.from(native)) {
        const value = native.getPropertyValue(property); const priority = native.getPropertyPriority(property);
        const expanded = boundary && property === 'font' ? Object.entries(expandFont(value)) : [];
        for (const [name, item] of expanded.length ? expanded : [[property, value]]) style[name!] = copyRelativeValue(name!, item!, rootFontSize, boundary, typeof id === 'string' ? variables[id] : undefined) + (priority ? '!important' : '');
      }
      component.style = style; component.dcStyleOrder = Object.keys(style);
    }
    if (Array.isArray(component.components)) component.components.forEach(child => { if (record(child)) resolveInline(child); });
  };
  clipboard.components.forEach(resolveInline);
  const contextual = materializeContextCss(clipboard.css ?? '', selector => [...elements].filter(([, element]) => { try { return element.matches(selector); } catch { return false; } }).map(([id]) => id));
  clipboard.contextCss = copyRelativeCss(contextual, rootFontSize, inheritance.inputs, expandFont, variables);
  return clipboard;
}
