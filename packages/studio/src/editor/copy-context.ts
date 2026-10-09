import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { materializeContextCss, copyRelativeCss, copyRelativeValue, inheritedProperties } from '@designcanvas/core/design-content';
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
  const expandFont = (value: string): Record<string, string> => { const style = dom.createElement('span').style; style.font = value; return Object.fromEntries([...inheritedProperties].filter(property => property.startsWith('font-') || property === 'line-height').map(property => [property, style.getPropertyValue(property)] as const).filter(([, item]) => item)); };
  const resolveInline = (component: Component) => {
    const id = record(component.attributes) ? component.attributes['data-dc-id'] : undefined;
    const boundary = typeof id === 'string' ? inheritance.inputs[id] : undefined;
    if (record(component.style)) {
      const style = component.style;
      const font = style.font;
      for (const [property, value] of Object.entries(style)) if (typeof value === 'string') style[property] = copyRelativeValue(property, value, rootFontSize, boundary);
      if (boundary && typeof font === 'string') for (const [property, value] of Object.entries(expandFont(font))) style[property] = copyRelativeValue(property, value, rootFontSize, boundary);
    }
    if (Array.isArray(component.components)) component.components.forEach(child => { if (record(child)) resolveInline(child); });
  };
  clipboard.components.forEach(resolveInline);
  const contextual = materializeContextCss(clipboard.css ?? '', selector => [...elements].filter(([, element]) => { try { return element.matches(selector); } catch { return false; } }).map(([id]) => id));
  clipboard.contextCss = copyRelativeCss(contextual, rootFontSize, inheritance.inputs, expandFont);
  return clipboard;
}
