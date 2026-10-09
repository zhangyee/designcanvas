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
  for (const [id, element] of elements) {
    const computed = dom.defaultView!.getComputedStyle(element);
    // Materialize each descendant's own inherited result, never the root's
    // resolved pixels for the entire subtree (e.g. currentColor or em fonts).
    // Typed OM retains computed semantics such as unitless line-height where
    // getComputedStyle exposes only a font-dependent used pixel value.
    const typed = element.computedStyleMap?.();
    const properties = new Set([...inheritedProperties, ...Array.from(computed).filter(name => name.startsWith('--'))]);
    clipboard.inherited[id] = Object.fromEntries([...properties].map(name => [name, typed?.get(name)?.toString() ?? computed.getPropertyValue(name)]).filter(([, value]) => value));
  }
  clipboard.contextCss = materializeContextCss(clipboard.css ?? '', selector => [...elements].filter(([, element]) => { try { return element.matches(selector); } catch { return false; } }).map(([id]) => id));
  return clipboard;
}
