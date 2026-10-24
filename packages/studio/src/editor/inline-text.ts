import type { ArtboardDocumentV1 } from '@designcanvas/core';
import type { StudioStore } from '../state/studio-store.js';
import { beginTextDraft, canEditText, registerTextBody, type TextDraft } from './text-draft.js';

/** Native listeners belong to the parent, never to projected scripts or Grapes RTE. */
export function attachInlineText(body: HTMLElement, document: ArtboardDocumentV1, store: StudioStore) {
  const unregister = registerTextBody(store, body);
  let active: { element: HTMLElement; draft: TextDraft } | undefined;
  const enter = (event: MouseEvent) => {
    const element = (event.target as Element).closest<HTMLElement>('[data-dc-id]');
    if (!element || active || store.state.pending || !canEditText(document, [element.dataset.dcId!])) return;
    event.preventDefault(); event.stopImmediatePropagation();
    store.select([element.dataset.dcId!]);
    const attributes = ['contenteditable', 'spellcheck', 'draggable', 'class', 'style', 'aria-description'].map(name => [name, element.getAttribute(name)] as const);
    const reset = () => {
      active = undefined;
      for (const [name, value] of attributes) { if (value === null) element.removeAttribute(name); else element.setAttribute(name, value); }
      element.removeEventListener('input', input); element.removeEventListener('keydown', key, true); element.removeEventListener('blur', blur); element.removeEventListener('paste', paste);
    };
    let draft: TextDraft;
    try { draft = beginTextDraft(store, document, [element.dataset.dcId!], reset); } catch (error) { store.fail(error); return; }
    let multiline = draft.initial.includes('\n');
    // plaintext-only stores native newlines in text nodes; innerText would apply
    // authored text-transform and whitespace rendering to the saved characters.
    const input = () => { const value = element.textContent ?? ''; multiline ||= value.includes('\n'); draft.preview(value, element); };
    const insert = (text: string) => {
      const selection = body.ownerDocument.getSelection(); if (!selection?.rangeCount) return;
      const range = selection.getRangeAt(0); if (!element.contains(range.commonAncestorContainer)) return;
      range.deleteContents(); const node = body.ownerDocument.createTextNode(text); range.insertNode(node); range.setStartAfter(node); range.collapse(true); selection.removeAllRanges(); selection.addRange(range); input();
    };
    const paste = (event: ClipboardEvent) => { event.preventDefault(); event.stopPropagation(); insert(event.clipboardData?.getData('text/plain') ?? ''); };
    const blur = () => { input(); void draft.commit(); };
    const key = (event: KeyboardEvent) => {
      event.stopPropagation();
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') { event.preventDefault(); draft.cancel(); element.blur(); }
      if (event.key === 'Enter') {
        if (!(event.metaKey || event.ctrlKey) && (multiline || event.shiftKey)) { multiline = true; element.style.whiteSpace = 'pre-wrap'; }
        else { event.preventDefault(); input(); void draft.commit(); element.blur(); }
      }
    };
    active = { element, draft };
    element.setAttribute('contenteditable', 'plaintext-only'); element.setAttribute('spellcheck', 'false'); element.setAttribute('draggable', 'false'); element.classList.add('dc-editable'); element.setAttribute('aria-description', 'Enter to save a single line; Shift+Enter for a new line; Cmd/Ctrl+Enter to save; Escape to cancel.');
    element.style.cursor = 'text'; element.style.outline = 'none'; element.style.boxShadow = '0 0 0 1.5px #c96442';
    element.addEventListener('input', input); element.addEventListener('keydown', key, true); element.addEventListener('blur', blur); element.addEventListener('paste', paste);
    element.focus();
  };
  const ownPress = (event: Event) => { if (active?.element.contains(event.target as Node)) event.stopImmediatePropagation(); };
  body.addEventListener('mousedown', ownPress, true); body.addEventListener('pointerdown', ownPress, true); body.addEventListener('click', ownPress, true); body.addEventListener('dblclick', ownPress, true);
  body.addEventListener('dblclick', enter, true);
  return { get editing() { return !!active; }, select(ids: string[]) { if (active && !ids.includes(active.element.dataset.dcId!)) void active.draft.commit(); }, destroy() { active?.draft.cancel(); unregister(); body.removeEventListener('dblclick', enter, true); body.removeEventListener('mousedown', ownPress, true); body.removeEventListener('pointerdown', ownPress, true); body.removeEventListener('click', ownPress, true); body.removeEventListener('dblclick', ownPress, true); } };
}
