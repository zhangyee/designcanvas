import { useEffect, useRef, useState } from 'react';
import type { RefObject, PointerEvent as ReactPointerEvent } from 'react';
import type { CanvasItemV1 } from '@designcanvas/core';
import type { StudioState, StudioStore } from '../state/studio-store.js';
import type { CanvasTransform } from './viewport.js';
import { CanvasItem } from './CanvasItem.js';
import { artboardCreationReason, inputOwnsKey, newArtboard, newCanvasItem } from './canvas-tools.js';
import type { CanvasTool } from './canvas-tools.js';
import type { Operation } from '../editor/commands.js';
type Draft = { item: CanvasItemV1; base: number; fresh: boolean };
type Gesture = { pointer: number; element: HTMLElement; x: number; y: number; zoom: number; item?: CanvasItemV1; resize?: boolean; board?: boolean; world: { x: number; y: number }; begun: boolean };
/** Local previews only. A draft/gesture carries its original revision into one canonical commit. */
export function CanvasItems({ store, state, tool, onTool, world, viewport, dark, onArtboard }: {
  onArtboard: (id: string) => void; store: StudioStore; state: StudioState; tool: CanvasTool; onTool: (tool: CanvasTool) => void;
  world: RefObject<HTMLDivElement | null>; viewport: RefObject<CanvasTransform>; dark: boolean;
}) {
  const [draft, setDraft] = useState<Draft>(); const draftRef = useRef<Draft | undefined>(undefined);
  const [preview, setPreview] = useState<CanvasItemV1>();
  const [outline, setOutline] = useState<{ x: number; y: number; width: number; height: number }>();
  const gesture = useRef<Gesture | undefined>(undefined);
  const setLocal = (next: Draft | undefined) => { draftRef.current = next; setDraft(next); store.setTextDraftDirty(!!next); };
  const finish = async (save: boolean) => {
    const current = draftRef.current; if (!current) return; setLocal(undefined); onTool('select');
    if (!save || (current.fresh && !current.item.text.trim())) return;
    const original = store.state.manifest?.canvasItems?.find(item => item.id === current.item.id);
    if (!current.fresh && original?.text === current.item.text) return;
    const success = await store.execute(current.fresh ? [{ type: 'canvas.item.create', item: current.item }] : [{ type: 'canvas.item.patch', itemId: current.item.id, path: ['text'], value: current.item.text }], true, current.base);
    if (success) store.selectCanvasItems([current.item.id]);
  };
  useEffect(() => {
    const current = draftRef.current;
    if (current && !current.fresh && !state.manifest?.canvasItems?.some(item => item.id === current.item.id)) {
      setLocal(undefined); onTool('select'); store.fail(new Error('Text draft discarded because this canvas item was deleted.'));
    }
  }, [state.manifest]);
  const cancel = () => {
    const current = gesture.current; gesture.current = undefined; setPreview(undefined); setOutline(undefined);
    if (current?.element.hasPointerCapture(current.pointer)) current.element.releasePointerCapture(current.pointer);
    if (current?.begun) store.cancel();
  };
  useEffect(() => {
    const blur = () => { cancel(); };
    const key = (event: KeyboardEvent) => {
      if (inputOwnsKey(event)) return;
      if (event.key === 'Escape') { cancel(); void finish(false); onTool('select'); }
      if ((event.key === 'Delete' || event.key === 'Backspace') && store.state.selectedCanvasItemIds.length && !store.state.pending && !draftRef.current) {
        event.preventDefault(); void store.execute(store.state.selectedCanvasItemIds.map(itemId => ({ type: 'canvas.item.delete', itemId })));
      }
    };
    window.addEventListener('blur', blur); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('blur', blur); window.removeEventListener('keydown', key); };
  });
  useEffect(() => () => { cancel(); store.setTextDraftDirty(false); }, [store]);
  const edit = (item: CanvasItemV1) => { if (store.state.pending || draftRef.current) return; store.selectCanvasItems([item.id]); setLocal({ item, base: store.state.manifest!.taskRevision, fresh: false }); };
  const startItem = (item: CanvasItemV1, event: ReactPointerEvent<HTMLElement>, resize: boolean) => {
    if (event.button !== 0 || tool !== 'select' || store.state.pending || draftRef.current) return;
    event.preventDefault(); event.stopPropagation(); store.selectCanvasItems([item.id]); event.currentTarget.focus();
    try { store.begin(); } catch (error) { store.fail(error); return; }
    gesture.current = { pointer: event.pointerId, element: event.currentTarget, x: event.clientX, y: event.clientY, zoom: viewport.current.zoom, item, resize, world: { x: 0, y: 0 }, begun: true };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const startPlacement = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || store.state.pending || draftRef.current || store.state.manifest?.readOnly || !store.state.manifest) return;
    event.preventDefault(); event.stopPropagation();
    const rect = world.current!.getBoundingClientRect(); const zoom = viewport.current.zoom;
    const position = { x: (event.clientX - rect.x) / zoom, y: (event.clientY - rect.y) / zoom };
    if (tool === 'text' || tool === 'note') { store.select([]); setLocal({ item: newCanvasItem(tool, position.x, position.y, dark), base: store.state.manifest.taskRevision, fresh: true }); return; }
    if (tool !== 'artboard') return;
    const reason = artboardCreationReason(store.state); if (reason) { store.fail(new Error(reason)); return; }
    try { store.begin(); } catch (error) { store.fail(error); return; }
    gesture.current = { pointer: event.pointerId, element: event.currentTarget, x: event.clientX, y: event.clientY, zoom, world: position, board: true, begun: true };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const boardBounds = (current: Gesture, x: number, y: number) => {
    const dx = (x - current.x) / current.zoom; const dy = (y - current.y) / current.zoom;
    return { x: current.world.x + Math.min(0, dx), y: current.world.y + Math.min(0, dy), width: Math.abs(dx), height: Math.abs(dy) };
  };
  const itemPreview = (current: Gesture, x: number, y: number) => {
    const item = current.item!; const dx = (x - current.x) / current.zoom; const dy = (y - current.y) / current.zoom;
    return current.resize ? { ...item, width: Math.max(1, item.width + dx) } : { ...item, x: item.x + dx, y: item.y + dy };
  };
  const move = (event: ReactPointerEvent) => {
    const current = gesture.current; if (!current || event.pointerId !== current.pointer) return;
    if (current.board) setOutline(boardBounds(current, event.clientX, event.clientY)); else setPreview(itemPreview(current, event.clientX, event.clientY));
  };
  const end = async (event: ReactPointerEvent) => {
    const current = gesture.current; if (!current || event.pointerId !== current.pointer) return;
    gesture.current = undefined; if (current.element.hasPointerCapture(current.pointer)) current.element.releasePointerCapture(current.pointer);
    const distance = Math.hypot(event.clientX - current.x, event.clientY - current.y);
    if (current.item) {
      const item = itemPreview(current, event.clientX, event.clientY); const paths = current.resize ? ['width'] as const : ['x', 'y'] as const;
      if (distance < 2) store.cancel(); else await store.end(paths.map(path => ({ type: 'canvas.item.patch', itemId: item.id, path: [path], value: item[path] })));
      setPreview(undefined); return;
    }
    let bounds = boardBounds(current, event.clientX, event.clientY);
    if (distance < 2) bounds = { ...current.world, width: store.state.active?.width ?? 800, height: store.state.active?.height ?? 600 };
    if (!bounds.width || !bounds.height) { store.cancel(); setOutline(undefined); return; }
    const artboard = newArtboard(store.state, bounds); const variants = store.state.manifest!.variants;
    const variant = variants.find(value => value.id === store.state.activeVariantId) ?? (variants.length === 1 ? variants[0] : undefined);
    const operations: Operation[] = variant ? [{ type: 'artboard.create', variantId: variant.id, artboard }] : [{ type: 'variant.create', variantId: crypto.randomUUID(), name: 'Direction 1', artboards: [artboard] }];
    const success = await store.end(operations); setOutline(undefined); onTool('select');
    if (success) { await store.activate(artboard.id); store.select([]); onArtboard(artboard.id); }
  };
  return <>
    <div className="dc-items-layer" onPointerMove={move} onPointerUp={event => { void end(event); }} onPointerCancel={cancel} onLostPointerCapture={cancel}>
      {(state.manifest?.canvasItems ?? []).map(item => { const shown = draft?.item.id === item.id ? draft.item : preview?.id === item.id ? preview : state.canvasItemPreview?.id === item.id ? state.canvasItemPreview : item; return <CanvasItem key={item.id} item={shown} selected={state.selectedCanvasItemIds.includes(item.id)} editing={draft?.item.id === item.id} onSelect={() => store.selectCanvasItems([item.id])} onEdit={() => edit(item)} onStart={(event, resize) => startItem(item, event, resize)} onText={text => { if (draftRef.current) setLocal({ ...draftRef.current, item: { ...draftRef.current.item, text } }); }} onFinish={save => { void finish(save); }} />; })}
      {draft?.fresh && <CanvasItem item={draft.item} selected editing onSelect={() => {}} onEdit={() => {}} onStart={() => {}} onText={text => { if (draftRef.current) setLocal({ ...draftRef.current, item: { ...draftRef.current.item, text } }); }} onFinish={save => { void finish(save); }} />}
      {outline && <div className="dc-creation-outline" data-testid="artboard-creation-preview" style={{ left: outline.x, top: outline.y, width: outline.width, height: outline.height }}><span>{Math.round(outline.width)} × {Math.round(outline.height)}</span></div>}
    </div>
    {!draft && (tool === 'text' || tool === 'note' || tool === 'artboard') && <div className="dc-placement-surface" aria-label="Canvas placement surface" style={{ transform: `translate(${-viewport.current.x / viewport.current.zoom}px, ${-viewport.current.y / viewport.current.zoom}px) scale(${1 / viewport.current.zoom})` }} onPointerDown={startPlacement} onPointerMove={move} onPointerUp={event => { void end(event); }} onPointerCancel={cancel} onLostPointerCapture={cancel} />}
  </>;
}
