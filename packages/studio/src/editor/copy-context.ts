import type { ArtboardDocumentV1 } from '@designcanvas/core';
import { inheritedProperties, materializeContextCss } from '@designcanvas/core/design-content';
import { copyLayers, record } from './commands.js';
import type { Component, LayerClipboard } from './commands.js';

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
  clipboard.inherited = {};
  for (const component of clipboard.components) {
    const id = record(component.attributes) ? component.attributes['data-dc-id'] : undefined;
    if (typeof id !== 'string') continue;
    const computed = dom.defaultView!.getComputedStyle(elements.get(id)!);
    // Computed inherited defaults retain the source's actual html/body/ancestor
    // cascade without transplanting document margins, backgrounds or padding.
    const properties = new Set([...inheritedProperties, ...Array.from(computed).filter(name => name.startsWith('--'))]);
    clipboard.inherited[id] = Object.fromEntries([...properties].map(name => [name, computed.getPropertyValue(name)]).filter(([, value]) => value));
  }
  clipboard.contextCss = materializeContextCss(clipboard.css ?? '', selector => [...elements].filter(([, element]) => { try { return element.matches(selector); } catch { return false; } }).map(([id]) => id));
  return clipboard;
}
