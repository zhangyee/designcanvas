import { useEffect, useRef, useState } from 'react';
import type { CanvasItemV1, JsonValue } from '@designcanvas/core';
import type { StudioState, StudioStore } from '../state/studio-store.js';
/** Canvas-only property drafts preview locally; their original revision never moves. */
export function CanvasPropertyField({ item, state, store, label, path, value, type = 'text', swatch = false, choices }: {
  item: CanvasItemV1; state: StudioState; store: StudioStore; label: string; path: string[]; value: string;
  type?: 'text' | 'number'; swatch?: boolean; choices?: string[];
}) {
  const [input, setInput] = useState(value);
  const session = useRef<{ base: number; original: CanvasItemV1; value: string; changed: boolean } | undefined>(undefined);
  const parse = (text: string): JsonValue | undefined => {
    if (type === 'number') { const number = Number(text); return text.trim() && Number.isFinite(number) && number > 0 ? number : undefined; }
    if (choices) return choices.includes(text) ? text : undefined;
    return /^#[\da-f]{6}$/i.test(text) ? text : undefined;
  };
  const clear = () => { session.current = undefined; store.setCanvasItemPreview(undefined); };
  useEffect(() => {
    if (session.current?.changed && session.current.base !== state.manifest?.taskRevision) {
      clear(); store.fail(new Error('Canvas item property draft discarded because the canonical design changed.'));
    }
    if (!session.current?.changed) setInput(value);
  }, [item, state.manifest?.taskRevision, value]);
  useEffect(() => () => {
    if (session.current?.changed) { clear(); store.fail(new Error('Canvas item property draft discarded because its selection changed.')); }
  }, [store]);
  const start = () => { session.current ??= { base: store.state.manifest!.taskRevision, original: item, value, changed: false }; };
  const change = (text: string) => {
    start(); setInput(text); const current = session.current!; current.value = text; current.changed = text !== value;
    const parsed = parse(text);
    const preview = parsed === undefined ? current.original : path[0] === 'width' ? { ...current.original, width: parsed as number } : { ...current.original, style: { ...current.original.style, [path[1]!]: parsed } };
    store.setCanvasItemPreview(current.changed ? preview : undefined);
  };
  const finish = async () => {
    const current = session.current; clear(); setInput(value);
    if (!current?.changed) return;
    const parsed = parse(current.value); if (parsed === undefined) return;
    if (current.base !== store.state.manifest?.taskRevision || store.state.pending) { store.fail(new Error('Canvas item property draft discarded because the canonical design changed.')); return; }
    await store.execute([{ type: 'canvas.item.patch', itemId: item.id, path, value: parsed }], true, current.base);
  };
  const props = { 'aria-label': label, value: input, disabled: state.pending, onFocus: start, onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => change(event.target.value), onBlur: () => { void finish(); }, onKeyDown: (event: React.KeyboardEvent<HTMLInputElement | HTMLSelectElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); clear(); setInput(value); }
    if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
  } };
  return <span className={`property-control${swatch ? ' property-color' : ''}`}>{swatch && <i aria-hidden="true" style={{ backgroundColor: input }} />}{choices ? <select {...props}>{choices.map(choice => <option key={choice} value={choice}>{choice === 'normal' ? 'Normal' : 'Bold'}</option>)}</select> : <input {...props} type={type} />}{type === 'number' && <span className="property-unit">px</span>}</span>;
}
