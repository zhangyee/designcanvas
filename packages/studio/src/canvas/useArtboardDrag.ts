import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import type { ArtboardDocumentV1 } from '@designcanvas/core';
import type { StudioStore, StudioState } from '../state/studio-store.js';
import { moveArtboard, record } from '../editor/commands.js';
import { snapArtboard } from './geometry.js';
import type { SnapGuide } from './geometry.js';
import type { ArtboardLayout } from './sections.js';
type Drag = { id: string; pointerId: number; target: HTMLElement; startX: number; startY: number; x: number; y: number; begun: boolean; free: boolean; variantId: string; homes: ArtboardLayout[]; order: string[] };
function finite(value: unknown): value is number { return typeof value === 'number' && Number.isFinite(value); }
function hasPlacement(document: ArtboardDocumentV1) { const home = document.projectData.dcCanvas; return record(home) && (finite(home.x) || finite(home.y)); }
function rowPositions(order: string[], homes: ArtboardLayout[], documents: StudioState['artboards']) {
  let nextX = 0;
  return Object.fromEntries(order.map(id => {
    const board = homes.find(home => home.id === id)!; const saved = documents[id]?.projectData.dcCanvas;
    const position = { x: record(saved) && finite(saved.x) ? saved.x : nextX, y: board.y };
    nextX += board.width + 48;
    return [id, position];
  }));
}
export function useArtboardDrag(store: StudioStore, state: StudioState, layouts: ArtboardLayout[], zoom: number) {
  const drag = useRef<Drag | undefined>(undefined);
  const [preview, setPreview] = useState<{ id: string; positions: Record<string, { x: number; y: number }>; homes: ArtboardLayout[]; active: boolean }>();
  const mounted = useRef(true); const [resetting, setResetting] = useState(false);
  const reset = () => { if (!mounted.current) return; setPreview(undefined); setGuides([]); setResetting(true); requestAnimationFrame(() => requestAnimationFrame(() => { if (mounted.current) setResetting(false); })); };
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const cancel = () => { const moving = drag.current; if (!moving) return; drag.current = undefined; if (moving?.target.hasPointerCapture(moving.pointerId)) moving.target.releasePointerCapture(moving.pointerId); reset(); if (moving?.begun) store.cancel(); };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; if (drag.current?.begun) store.cancel(); }; }, [store]);
  useEffect(() => { if (drag.current && !layouts.some(board => board.id === drag.current!.id)) cancel(); }, [state.manifest]);
  const start = (id: string, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (preview && !preview.active) || state.pending || state.manifest?.readOnly) return;
    const layout = layouts.find(board => board.id === id); const document = state.artboards[id]; if (!layout || !document) return;
    event.preventDefault(); event.stopPropagation();
    const homes = layouts.filter(board => board.variantId === layout.variantId);
    drag.current = { id, pointerId: event.pointerId, target: event.currentTarget, startX: event.clientX, startY: event.clientY, x: layout.x, y: layout.y, begun: false, free: hasPlacement(document), variantId: layout.variantId, homes, order: homes.map(board => board.id) };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: ReactPointerEvent<HTMLElement>) => {
    const moving = drag.current; if (!moving) return;
    const dx = (event.clientX - moving.startX) / zoom; const dy = (event.clientY - moving.startY) / zoom;
    if (!moving.begun) { if (Math.hypot(dx, dy) < 2 / zoom) return; try { store.begin(); moving.begun = true; } catch { cancel(); return; } }
    if (moving.free) {
      const document = state.artboards[moving.id]!;
      const next = snapArtboard({ x: moving.x + dx, y: moving.y + dy, width: document.width, height: document.height }, layouts.filter(board => board.id !== moving.id), 5 / zoom);
      setPreview({ id: moving.id, positions: { [moving.id]: next }, homes: moving.homes, active: true }); setGuides(next.guides);
    } else {
      let nearest = 0; let best = Infinity;
      moving.homes.forEach((home, index) => { const distance = Math.abs(home.x - moving.x - dx); if (distance < best) { best = distance; nearest = index; } });
      moving.order = moving.homes.map(home => home.id).filter(id => id !== moving.id); moving.order.splice(nearest, 0, moving.id);
      // Source nearest-slot thresholds remain fixed. Heterogeneous canonical
      // widths need their final row spacing during preview; saved homes stay put.
      const positions = rowPositions(moving.order, moving.homes, state.artboards);
      positions[moving.id] = { x: moving.x + dx, y: moving.y };
      setPreview({ id: moving.id, positions, homes: moving.homes, active: true });
    }
  };
  const end = (event: ReactPointerEvent<HTMLElement>) => {
    const moving = drag.current; if (!moving) return; drag.current = undefined;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (!moving.begun) return;
    const document = store.state.artboards[moving.id];
    const clear = reset;
    if (!document) { store.cancel(); clear(); return; }
    if (moving.free) {
      const next = snapArtboard({ x: moving.x + (event.clientX - moving.startX) / zoom, y: moving.y + (event.clientY - moving.startY) / zoom, width: document.width, height: document.height }, layouts.filter(board => board.id !== moving.id), 5 / zoom);
      if (next.x === moving.x && next.y === moving.y) { store.cancel(); clear(); }
      else { setPreview(value => value ? { ...value, active: false } : value); void store.end([{ type: 'artboard.replace', artboard: moveArtboard(document, next.x, next.y) }]).finally(clear); }
    } else if (moving.order.every((id, index) => id === moving.homes[index]!.id)) { store.cancel(); clear(); }
    else {
      // Settle visually while the transaction commits immediately. No delayed
      // callback can retain a gesture guard or write after cancellation/unmount.
      setPreview({ id: moving.id, active: false, homes: moving.homes, positions: rowPositions(moving.order, moving.homes, state.artboards) });
      void Promise.all([store.end([{ type: 'artboard.reorder', variantId: moving.variantId, artboardIds: moving.order }]), new Promise(resolve => setTimeout(resolve, 180))]).finally(clear);
    }
  };
  return { preview, resetting, guides, start, move, end, cancel };
}
