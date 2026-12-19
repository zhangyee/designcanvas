import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { canvasArtboardPlacement } from '@designcanvas/core/canvas-layout';
import type { StudioStore, StudioState } from '../state/studio-store.js';
import { moveArtboard } from '../editor/commands.js';
import { snapArtboard } from './geometry.js';
import type { SnapGuide } from './geometry.js';
import { sectionLayouts } from './sections.js';
import type { ArtboardLayout } from './sections.js';
type ArtboardPositions = Record<string, { x: number; y: number }>;
type Drag = { id: string; pointerId: number; target: HTMLElement; startX: number; startY: number; x: number; y: number; begun: boolean; free: boolean; taskRevision: number; variantId: string; homes: ArtboardLayout[]; candidates: ArtboardLayout[]; order: string[]; positions: ArtboardPositions };

function reorderedPositions(state: StudioState, moving: Drag, zoom: number): ArtboardPositions {
  const manifest = state.manifest!;
  const variants = manifest.variants.map(variant => {
    if (variant.id !== moving.variantId) return variant;
    const refs = new Map(variant.artboards.map(board => [board.id, board]));
    return { ...variant, artboards: moving.order.map(id => refs.get(id)!) };
  });
  const section = sectionLayouts({ ...manifest, variants }, state.artboards, zoom).find(section => section.id === moving.variantId)!;
  return Object.fromEntries(section.boards.map(({ id, x, y }) => [id, { x, y }]));
}
export function useArtboardDrag(store: StudioStore, state: StudioState, layouts: ArtboardLayout[], zoom: number) {
  const drag = useRef<Drag | undefined>(undefined);
  const [preview, setPreview] = useState<{ id: string; positions: ArtboardPositions; homes: ArtboardLayout[]; active: boolean }>();
  const mounted = useRef(true); const [resetting, setResetting] = useState(false);
  const reset = () => { if (!mounted.current) return; setPreview(undefined); setGuides([]); setResetting(true); requestAnimationFrame(() => requestAnimationFrame(() => { if (mounted.current) setResetting(false); })); };
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const cancel = () => { const moving = drag.current; if (!moving) return; drag.current = undefined; if (moving?.target.hasPointerCapture(moving.pointerId)) moving.target.releasePointerCapture(moving.pointerId); reset(); if (moving?.begun) store.cancel(); };
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; if (drag.current?.begun) store.cancel(); }; }, [store]);
  useEffect(() => { if (drag.current && !layouts.some(board => board.id === drag.current!.id)) cancel(); }, [state.manifest]);
  const start = (id: string, event: ReactPointerEvent<HTMLElement>) => {
    if (event.button !== 0 || (preview && !preview.active) || state.pending || !state.manifest || state.manifest.readOnly) return;
    const layout = layouts.find(board => board.id === id); const document = state.artboards[id]; if (!layout || !document) return;
    event.preventDefault(); event.stopPropagation();
    const homes = layouts.filter(board => board.variantId === layout.variantId);
    const placement = canvasArtboardPlacement(document);
    const candidates = homes.filter(home => {
      const peer = canvasArtboardPlacement(state.artboards[home.id]);
      return peer.group === placement.group && peer.x === undefined && peer.y === undefined;
    });
    drag.current = { id, pointerId: event.pointerId, target: event.currentTarget, startX: event.clientX, startY: event.clientY, x: layout.x, y: layout.y, begun: false, free: placement.x !== undefined || placement.y !== undefined, taskRevision: state.manifest.taskRevision, variantId: layout.variantId, homes, candidates, order: homes.map(board => board.id), positions: Object.fromEntries(homes.map(({ id, x, y }) => [id, { x, y }])) };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: ReactPointerEvent<HTMLElement>) => {
    const moving = drag.current; if (!moving) return;
    if (moving.taskRevision !== store.state.manifest?.taskRevision) { cancel(); return; }
    const dx = (event.clientX - moving.startX) / zoom; const dy = (event.clientY - moving.startY) / zoom;
    if (!moving.begun) { if (Math.hypot(dx, dy) < 2 / zoom) return; try { store.begin(); moving.begun = true; } catch { cancel(); return; } }
    if (moving.free) {
      const document = state.artboards[moving.id]!;
      const next = snapArtboard({ x: moving.x + dx, y: moving.y + dy, width: document.width, height: document.height }, layouts.filter(board => board.id !== moving.id), 5 / zoom);
      setPreview({ id: moving.id, positions: { [moving.id]: next }, homes: moving.homes, active: true }); setGuides(next.guides);
    } else {
      const x = moving.x + dx;
      const y = moving.candidates.some(home => home.y !== moving.y) ? moving.y + dy : moving.y;
      let nearest = 0;
      let bestRow = Infinity;
      let bestColumn = Infinity;
      moving.candidates.forEach((home, index) => {
        const row = Math.abs(home.y - y);
        const column = Math.abs(home.x - x);
        if (row < bestRow || (row === bestRow && column < bestColumn)) { bestRow = row; bestColumn = column; nearest = index; }
      });
      const peers = new Set(moving.candidates.map(home => home.id));
      const reordered = [...peers].filter(id => id !== moving.id);
      reordered.splice(nearest, 0, moving.id);
      let peerIndex = 0;
      const order = moving.homes.map(({ id }) => peers.has(id) ? reordered[peerIndex++]! : id);
      if (order.some((id, index) => id !== moving.order[index])) {
        moving.order = order;
        moving.positions = reorderedPositions(state, moving, zoom);
      }
      const positions = { ...moving.positions, [moving.id]: { x, y } };
      setPreview({ id: moving.id, positions, homes: moving.homes, active: true });
    }
  };
  const end = (event: ReactPointerEvent<HTMLElement>) => {
    const moving = drag.current; if (!moving) return;
    if (moving.taskRevision !== store.state.manifest?.taskRevision) { cancel(); return; }
    drag.current = undefined;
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
      setPreview({ id: moving.id, active: false, homes: moving.homes, positions: moving.positions });
      void Promise.all([store.end([{ type: 'artboard.reorder', variantId: moving.variantId, artboardIds: moving.order }]), new Promise(resolve => setTimeout(resolve, 180))]).finally(clear);
    }
  };
  return { preview, resetting, guides, start, move, end, cancel };
}
