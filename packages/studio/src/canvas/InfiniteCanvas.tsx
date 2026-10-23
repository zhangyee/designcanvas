import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { StudioStore, StudioState } from '../state/studio-store.js';
import { ArtboardEditor } from '../editor/ArtboardEditor.js';
import { VirtualArtboard } from './VirtualArtboard.js';
import { ArtboardFrame } from './ArtboardFrame.js';
import { CanvasToolbar } from './CanvasToolbar.js';
import type { CanvasTheme } from './CanvasToolbar.js';
import { moveArtboard } from '../editor/commands.js';
import { snapArtboard } from './geometry.js';
import type { SnapGuide } from './geometry.js';
import { artboardLayouts, fitBounds, zoomAt } from './viewport.js';
import type { CanvasBounds, CanvasTransform } from './viewport.js';
export interface InfiniteCanvasProps {
  store: StudioStore; state: StudioState; selectedArtboardId?: string | undefined;
  onSelectArtboard?: ((id: string) => void) | undefined; onOpenProperties?: (() => void) | undefined;
  onPreview?: ((id: string, mode: 'canvas' | 'fullscreen') => void) | undefined;
}
export function InfiniteCanvas({ store, state, selectedArtboardId, onSelectArtboard, onOpenProperties, onPreview }: InfiniteCanvasProps) {
  const [view, setView] = useState<CanvasTransform>({ x: 60, y: 184, zoom: 1 }); const host = useRef<HTMLDivElement>(null);
  const [theme, setTheme] = useState<CanvasTheme>('dark');
  const [focus, setFocus] = useState<string>(); const previous = useRef<CanvasTransform | undefined>(undefined);
  const [temporary, setTemporary] = useState<{ id: string; x: number; y: number }>();
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const boardDrag = useRef<{ id: string; x: number; y: number; startX: number; startY: number } | undefined>(undefined);
  const drag = useRef<{ x: number; y: number } | undefined>(undefined);
  const layouts = artboardLayouts(state.manifest, state.artboards);
  const layoutsRef = useRef(layouts); layoutsRef.current = layouts;
  const selected = selectedArtboardId ?? state.active?.id;
  const fit = (all: boolean) => {
    const candidates = all ? layouts : layouts.filter(board => board.id === selected);
    if (!host.current || !candidates.length) return;
    const x = Math.min(...candidates.map(board => board.x)); const y = Math.min(...candidates.map(board => board.y));
    const bounds = { x, y, width: Math.max(...candidates.map(board => board.x + board.width)) - x, height: Math.max(...candidates.map(board => board.y + board.height)) - y };
    setView(fitBounds(bounds, { width: host.current.clientWidth, height: host.current.clientHeight }, 64));
  };
  const changeZoom = (zoom: number) => setView(value => zoomAt(value, { x: (host.current?.clientWidth ?? 0) / 2, y: (host.current?.clientHeight ?? 0) / 2 }, zoom));
  const select = (id: string) => { onSelectArtboard?.(id); if (state.active?.id !== id) void store.activate(id); };
  const focusBoard = (id: string) => {
    const board = layouts.find(board => board.id === id); if (!board || !host.current) return;
    if (!previous.current) previous.current = view;
    setFocus(id); select(id); setView(fitBounds(board, { width: host.current.clientWidth, height: host.current.clientHeight }, 64));
  };
  const exitFocus = () => { setFocus(undefined); if (previous.current) setView(previous.current); previous.current = undefined; };
  useEffect(() => {
    if (!focus) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); exitFocus(); }
      const target = event.target instanceof HTMLIFrameElement ? event.target.contentDocument?.activeElement : event.target as Element | null;
      if (target?.closest('input,textarea,[contenteditable=true]')) return;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const boards = layoutsRef.current; const index = boards.findIndex(board => board.id === focus); const next = boards[(index + (event.key === 'ArrowLeft' ? -1 : 1) + boards.length) % boards.length];
        if (next) { event.preventDefault(); focusBoard(next.id); }
      }
    };
    window.addEventListener('keydown', onKey);
    // GrapesJS already forwards iframe keyboard events to the parent. One
    // listener avoids handling arrow navigation twice and fetching twice.
    return () => window.removeEventListener('keydown', onKey);
  }, [focus]);
  useEffect(() => { if (focus && !layouts.some(board => board.id === focus)) exitFocus(); }, [focus, state.manifest]);
  useEffect(() => {
    const element = host.current; if (!element) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault(); const rect = element.getBoundingClientRect();
      // GrapesJS delegates iframe wheel events using iframe-local coordinates.
      // Convert those to screen space before calculating the pointer's world home.
      const target = event.target;
      const frame = target instanceof HTMLIFrameElement ? target : undefined;
      const frameRect = frame?.getBoundingClientRect();
      const x = frame && frameRect ? frameRect.x + event.clientX * frameRect.width / frame.clientWidth : event.clientX;
      const y = frame && frameRect ? frameRect.y + event.clientY * frameRect.height / frame.clientHeight : event.clientY;
      setView(value => event.ctrlKey || event.metaKey ? zoomAt(value, { x: x - rect.x, y: y - rect.y }, value.zoom * Math.exp(-event.deltaY * .01)) : { ...value, x: value.x - event.deltaX, y: value.y - event.deltaY });
    };
    element.addEventListener('wheel', wheel, { passive: false }); return () => element.removeEventListener('wheel', wheel);
  }, []);
  const snap = (id: string, x: number, y: number) => {
    const document = state.artboards[id]!;
    return snapArtboard({ x, y, width: document.width, height: document.height }, layouts.filter(board => board.id !== id), 5 / view.zoom);
  };
  const cancelMove = () => { if (boardDrag.current) { boardDrag.current = undefined; setTemporary(undefined); setGuides([]); store.cancel(); } };
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<{ distance: number; center: { x: number; y: number }; view: CanvasTransform } | undefined>(undefined);
  const screenPoint = (clientX: number, clientY: number) => { const rect = host.current!.getBoundingClientRect(); return { x: clientX - rect.x, y: clientY - rect.y }; };
  const sectionBounds: CanvasBounds | undefined = layouts.length ? { x: Math.min(...layouts.map(board => board.x)), y: Math.min(...layouts.map(board => board.y)), width: 0, height: 0 } : undefined;
  return <section className={`studio-canvas dc-canvas${focus ? ' dc-focus-mode' : ''}`} data-theme={theme} aria-label="Design canvas">
    <CanvasToolbar zoom={view.zoom} onZoom={changeZoom} onFit={fit} theme={theme} onTheme={setTheme} />
    {focus && <div className="dc-focus-controls"><button onClick={() => { const index = layouts.findIndex(board => board.id === focus); const next = layouts[(index - 1 + layouts.length) % layouts.length]; if (next) focusBoard(next.id); }} aria-label="Previous artboard">←</button><span>{state.artboards[focus]?.name}</span><button onClick={() => { const index = layouts.findIndex(board => board.id === focus); const next = layouts[(index + 1) % layouts.length]; if (next) focusBoard(next.id); }} aria-label="Next artboard">→</button><button onClick={exitFocus}>Exit focus</button></div>}
    <div ref={host} className="canvas-viewport" style={{ backgroundSize: `${120 * view.zoom}px ${120 * view.zoom}px`, backgroundPosition: `${view.x}px ${view.y}px` }} onPointerDown={event => {
      if (event.button !== 1 && event.target !== event.currentTarget && event.target !== event.currentTarget.querySelector('.canvas-world')) return;
      if (event.button !== 0 && event.button !== 1) return;
      event.preventDefault(); store.select([]); event.currentTarget.setPointerCapture(event.pointerId);
      pointers.current.set(event.pointerId, screenPoint(event.clientX, event.clientY));
      drag.current = { x: event.clientX - view.x, y: event.clientY - view.y };
      if (pointers.current.size === 2) { const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }]; pinch.current = { distance: Math.hypot(a.x - b.x, a.y - b.y), center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, view }; }
    }} onPointerMove={event => {
      if (!pointers.current.has(event.pointerId)) return; pointers.current.set(event.pointerId, screenPoint(event.clientX, event.clientY));
      if (pinch.current && pointers.current.size === 2) { const [a, b] = [...pointers.current.values()] as [{ x: number; y: number }, { x: number; y: number }]; const start = pinch.current; const next = zoomAt(start.view, start.center, start.view.zoom * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, start.distance)); setView({ ...next, x: next.x + (a.x + b.x) / 2 - start.center.x, y: next.y + (a.y + b.y) / 2 - start.center.y }); }
      else if (drag.current) setView(value => ({ ...value, x: event.clientX - drag.current!.x, y: event.clientY - drag.current!.y }));
    }} onPointerUp={event => { pointers.current.delete(event.pointerId); drag.current = undefined; pinch.current = undefined; }} onPointerCancel={event => { pointers.current.delete(event.pointerId); drag.current = undefined; pinch.current = undefined; }}>
      <div className="canvas-world" style={{ transform: `translate(${view.x}px,${view.y}px) scale(${view.zoom})`, '--dc-inv-zoom': 1 / view.zoom } as CSSProperties}>
        {sectionBounds && !focus && <div className="dc-sectionhead" style={{ left: sectionBounds.x, top: sectionBounds.y - 136 / view.zoom }}><div className="dc-title">{state.manifest?.name}</div><div className="dc-subtitle">{state.manifest?.variants.map(variant => variant.name).join(' · ')}</div></div>}
        {layouts.map(layout => {
          const document = state.artboards[layout.id]; const board = state.manifest!.variants.flatMap(variant => variant.artboards).find(board => board.id === layout.id)!;
          const x = temporary?.id === board.id ? temporary.x : layout.x; const y = temporary?.id === board.id ? temporary.y : layout.y;
          return <ArtboardFrame key={board.id} {...layout} x={x} y={y} name={board.name} selected={selected === board.id} focused={focus === board.id} hidden={!!focus && focus !== board.id} onSelect={() => select(board.id)} onFocus={() => focusBoard(board.id)} onOpenProperties={onOpenProperties ? () => { select(board.id); onOpenProperties(); } : undefined} onPreview={onPreview ? mode => onPreview(board.id, mode) : undefined}
            onMoveStart={event => { if (event.button !== 0 || !document || state.pending) return; event.preventDefault(); event.stopPropagation(); store.begin(); boardDrag.current = { id: board.id, x, y, startX: event.clientX, startY: event.clientY }; event.currentTarget.setPointerCapture(event.pointerId); }}
            onMove={event => { const moving = boardDrag.current; if (moving) { const next = snap(moving.id, moving.x + (event.clientX - moving.startX) / view.zoom, moving.y + (event.clientY - moving.startY) / view.zoom); setTemporary({ id: moving.id, x: next.x, y: next.y }); setGuides(next.guides); } }}
            onMoveEnd={event => { const moving = boardDrag.current; if (!moving || !document) return; boardDrag.current = undefined; setTemporary(undefined); setGuides([]); const next = snap(moving.id, moving.x + (event.clientX - moving.startX) / view.zoom, moving.y + (event.clientY - moving.startY) / view.zoom); if (next.x === moving.x && next.y === moving.y) store.cancel(); else void store.end([{ type: 'artboard.replace', artboard: moveArtboard(document, next.x, next.y) }]); }} onMoveCancel={cancelMove}>
            {state.active?.id === board.id ? <ArtboardEditor document={state.active} store={store} selected={state.selected} /> : <VirtualArtboard document={document} name={board.name} width={layout.width} height={layout.height} url={`${store.client.projectionUrl(board.id)}?revision=${state.projectionVersions[board.id] ?? 0}`} activate={() => select(board.id)} />}
          </ArtboardFrame>;
        })}
        {guides.map(guide => <div key={guide.axis} data-testid="artboard-snap-guide" aria-hidden="true" style={{ position: 'absolute', pointerEvents: 'none', background: '#e348a0', zIndex: 5, ...(guide.axis === 'x' ? { left: guide.position, top: -1000, width: 1 / view.zoom, height: 4000 } : { top: guide.position, left: -1000, height: 1 / view.zoom, width: 4000 }) }} />)}
      </div>
    </div>
    {state.manifest && !layouts.length && <p>{state.briefConfirmed ? 'No artboards yet. Create an artboard from the navigation panel.' : 'No artboards yet. Confirm the design brief before generating artboards.'}</p>}
  </section>;
}
