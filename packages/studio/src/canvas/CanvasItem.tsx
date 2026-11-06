import { useLayoutEffect, useRef } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import type { CanvasItemV1 } from '@designcanvas/core';
export function CanvasItem({ item, selected, editing, onSelect, onEdit, onStart, onText, onFinish }: {
  item: CanvasItemV1; selected: boolean; editing: boolean;
  onSelect: () => void; onEdit: () => void; onStart: (event: ReactPointerEvent<HTMLElement>, resize: boolean) => void;
  onText: (text: string) => void; onFinish: (save: boolean) => void;
}) {
  const editor = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { if (editing) { editor.current?.focus(); editor.current?.setSelectionRange(item.text.length, item.text.length); } }, [editing]);
  useLayoutEffect(() => { if (editor.current) { editor.current.style.height = '0'; editor.current.style.height = `${editor.current.scrollHeight}px`; } }, [item.text, item.width, item.style.fontSize, editing]);
  const style: CSSProperties = { left: item.x, top: item.y, width: item.width, fontSize: item.style.fontSize, fontWeight: item.style.fontWeight, lineHeight: item.style.lineHeight, color: item.style.color, backgroundColor: item.style.backgroundColor, padding: `${item.style.paddingY ?? 0}px ${item.style.paddingX ?? 0}px`, transform: `rotate(${item.style.rotation ?? 0}deg)` };
  return <div data-canvas-item={item.id} data-item-type={item.type} data-selected={selected} className={`dc-canvas-item dc-canvas-${item.type}`} style={style} tabIndex={0} role="group" aria-label={`Canvas ${item.type}`} onPointerDown={event => { if (editing) { event.stopPropagation(); return; } onStart(event, false); }} onClick={event => { event.stopPropagation(); if (!editing) onSelect(); }} onDoubleClick={event => { event.stopPropagation(); onEdit(); }} onKeyDown={event => { if (!editing && event.key === 'Enter') { event.preventDefault(); onEdit(); } }}>
    {editing ? <textarea ref={editor} aria-label="Canvas item text" value={item.text} spellCheck={false} onChange={event => onText(event.target.value)} onBlur={() => onFinish(true)} onKeyDown={event => {
      event.stopPropagation(); if (event.nativeEvent.isComposing) return;
      if (event.key === 'Escape') { event.preventDefault(); onFinish(false); }
      else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); onFinish(true); }
    }} /> : <div className="dc-item-body">{item.text || '\u200b'}</div>}
    {selected && !editing && <button className="dc-item-resize" aria-label="Resize canvas item" onPointerDown={event => onStart(event, true)} onClick={event => event.stopPropagation()} />}
  </div>;
}
