import { useLayoutEffect, useRef } from 'react';
import type { StudioStore } from '../state/studio-store.js';
export function InlineLabel({ name, label, pending, className = '', currentName, onCommit }: { name: string; label: string; pending: boolean; className?: string; currentName: () => string; onCommit: (name: string) => Promise<unknown> }) {
  const editor = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (pending && editor.current) editor.current.textContent = currentName(); }, [name, pending]);
  return <div ref={editor} className={`${className} dc-editable`} contentEditable={!pending} aria-readonly={pending} suppressContentEditableWarning role="textbox" aria-label={label} onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()} onBlur={async event => {
    const element = event.currentTarget; const value = element.textContent?.trim() ?? '';
    const restore = () => { element.textContent = currentName(); };
    restore();
    if (value && value !== currentName() && !pending) { await onCommit(value); restore(); }
  }} onKeyDown={event => { if (event.key === 'Enter' || event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (event.key === 'Escape') event.currentTarget.textContent = currentName(); event.currentTarget.blur(); } }}>{name}</div>;
}
export function TaskName({ name, store, pending, className = '', label = 'Task title' }: { name: string; store: StudioStore; pending: boolean; className?: string; label?: string }) {
  return <InlineLabel name={name} label={label} pending={pending} className={className} currentName={() => store.state.manifest?.name ?? name} onCommit={value => store.execute([{ type: 'task.rename', name: value }])} />;
}
