import { useLayoutEffect, useRef } from 'react';
import type { StudioStore } from '../state/studio-store.js';
export function InlineLabel({ name, label, pending, className = '', currentName, onCommit, onEditStart, onInvalid }: { name: string; label: string; pending: boolean; className?: string; currentName: () => string; onCommit: (name: string) => Promise<unknown>; onEditStart?: () => void; onInvalid?: (error: Error) => void }) {
  const editor = useRef<HTMLDivElement>(null); const editing = useRef(false); const composing = useRef(false);
  // Revision-guarded labels own focused drafts until the caller checks their
  // edit-start revision. Unguarded labels keep restoring canonical text.
  useLayoutEffect(() => {
    const element = editor.current; if (!element) return;
    if (pending) {
      const discarded = editing.current && (element.textContent?.trim() ?? '') !== currentName();
      editing.current = false; composing.current = false; element.textContent = currentName();
      if (discarded) onInvalid?.(new Error('Text draft discarded because the canonical design changed.'));
    } else if (!editing.current || !onEditStart) element.textContent = name;
  }, [name, pending]);
  return <div ref={editor} className={`${className} dc-editable`} contentEditable={!pending} aria-readonly={pending} suppressContentEditableWarning role="textbox" aria-label={label} onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onFocus={() => { editing.current = true; onEditStart?.(); }} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} onBlur={async event => {
    const element = event.currentTarget; const value = element.textContent?.trim() ?? '';
    editing.current = false; composing.current = false;
    const restore = () => { element.textContent = currentName(); };
    restore();
    if (pending) { if (value !== currentName()) onInvalid?.(new Error('Text draft discarded because the canonical design changed.')); return; }
    if (!value) { onInvalid?.(new Error(`${label} must not be empty`)); return; }
    if (value !== currentName()) { await onCommit(value); restore(); }
  }} onKeyDown={event => {
    if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) { event.stopPropagation(); return; }
    if (event.key === 'Enter' || event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (event.key === 'Escape') event.currentTarget.textContent = currentName(); event.currentTarget.blur(); }
  }} />;
}
export function TaskName({ name, store, pending, className = '', label = 'Task title' }: { name: string; store: StudioStore; pending: boolean; className?: string; label?: string }) {
  const revision = useRef<number | undefined>(undefined);
  return <InlineLabel name={name} label={label} pending={pending} className={className} currentName={() => store.state.manifest?.name ?? name} onEditStart={() => { revision.current = store.state.manifest?.taskRevision; }} onCommit={value => store.execute([{ type: 'task.rename', name: value }], true, revision.current)} onInvalid={error => store.fail(error)} />;
}
export function VariantName({ name, variantId, store, pending, className = '' }: { name: string; variantId: string; store: StudioStore; pending: boolean; className?: string }) {
  const revision = useRef<number | undefined>(undefined);
  return <InlineLabel name={name} label="Variant name" pending={pending} className={className} currentName={() => store.state.manifest?.variants.find(variant => variant.id === variantId)?.name ?? name} onEditStart={() => { revision.current = store.state.manifest?.taskRevision; }} onInvalid={error => store.fail(error)} onCommit={value => store.execute([{ type: 'variant.rename', variantId, name: value }], true, revision.current)} />;
}
