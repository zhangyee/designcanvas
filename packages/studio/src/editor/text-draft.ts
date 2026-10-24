import { sanitizeDesignHtml } from '@designcanvas/core/design-content';
import type { ArtboardDocumentV1 } from '@designcanvas/core';
import type { StudioStore } from '../state/studio-store.js';
import { assertEditable, layers, record, replaceText, type Component } from './commands.js';

const bodies = new WeakMap<StudioStore, HTMLElement>();
export function registerTextBody(store: StudioStore, body: HTMLElement) {
  bodies.set(store, body);
  return () => { if (bodies.get(store) === body) bodies.delete(store); };
}
function textChildren(component: Component) {
  return [...(typeof component.content === 'string' ? sanitizeDesignHtml(component.content).components : []), ...(Array.isArray(component.components) ? component.components : [])];
}
/** Only plain text leaves are replaceable; never remove authored descendants. */
export function isTextLeaf(component: Component): boolean {
  const children = textChildren(component);
  return component.type !== 'wrapper' && children.length > 0 && children.every(child => record(child) && child.type === 'textnode');
}
export function leafText(component: Component) {
  return textChildren(component).filter(record).map(child => String(child.content ?? '')).join('');
}
export function canEditText(document: ArtboardDocumentV1, ids: string[]) {
  const all = layers(document);
  try { assertEditable(document, ids); } catch { return false; }
  return ids.length > 0 && ids.every(id => {
    let layer = all.find(item => item.id === id);
    if (!layer || !isTextLeaf(layer.component)) return false;
    while (layer) { if (document.nodes.find(node => node.id === layer!.id)?.hidden) return false; layer = all.find(item => item.id === layer!.parentId); }
    return true;
  });
}
export type TextDraft = ReturnType<typeof beginTextDraft>;
/** A local preview owns no canonical model and never holds the transaction queue. */
export function beginTextDraft(store: StudioStore, document: ArtboardDocumentV1, ids: string[], onClose: (submitted: boolean) => void = () => {}) {
  if (store.state.pending || store.state.manifest?.readOnly || store.state.active !== document || !canEditText(document, ids)) throw new Error('TEXT_NOT_EDITABLE');
  const baseRevision = store.state.manifest!.taskRevision;
  const initial = leafText(layers(document).find(layer => layer.id === ids[0])!.component);
  const elements = ids.flatMap(id => { const element = bodies.get(store)?.querySelector<HTMLElement>(`[data-dc-id="${id}"]`); return element ? [element] : []; });
  const originals = elements.map(element => ({ element, children: Array.from(element.childNodes).map(child => child.cloneNode(true)), style: element.getAttribute('style') }));
  let value = initial; let closed = false;
  const restore = () => { for (const { element, children, style } of originals) { element.replaceChildren(...children); if (style === null) element.removeAttribute('style'); else element.setAttribute('style', style); } };
  const close = (restorePreview = true) => { if (closed) return false; closed = true; unsubscribe(); if (restorePreview) restore(); onClose(!restorePreview); store.setTextDraftDirty(false); return true; };
  const unsubscribe = store.subscribe(() => {
    if (store.state.active !== document || store.state.manifest?.taskRevision !== baseRevision) {
      if (close() && value !== initial) store.fail(new Error('Text draft discarded because the canonical design changed.'));
    }
  });
  return {
    initial,
    get closed() { return closed; },
    preview(text: string, source?: HTMLElement) { if (closed) return; value = text; store.setTextDraftDirty(value !== initial); for (const element of elements) { if (element !== source) element.textContent = text; if (text.includes('\n')) element.style.whiteSpace = 'pre-wrap'; } },
    cancel: () => close(),
    async commit() {
      if (value === initial) { close(); return false; }
      if (!close(false)) return false;
      // Editing chrome retires at submission, but the preview remains until the
      // canonical response replaces the body. A rejected save restores originals.
      for (const element of elements) { element.textContent = value; if (value.includes('\n')) element.style.whiteSpace = 'pre-wrap'; }
      const saved = await store.execute([{ type: 'artboard.replace', artboard: replaceText(document, ids, value) }], true, baseRevision);
      if (!saved) restore();
      return saved;
    },
  };
}
