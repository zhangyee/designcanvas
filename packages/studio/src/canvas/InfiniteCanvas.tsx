import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { StudioStore, StudioState } from '../state/studio-store.js';
import { ArtboardEditor } from '../editor/ArtboardEditor.js';
import { VirtualArtboard } from './VirtualArtboard.js';
import { ArtboardFrame } from './ArtboardFrame.js';
import { BriefNotes } from './BriefNotes.js';
import { CanvasToolbar } from './CanvasToolbar.js';
import { moveArtboard } from '../editor/commands.js';
import { snapArtboard } from './geometry.js';
import type { SnapGuide } from './geometry.js';
import { fitBounds, zoomAt } from './viewport.js';
import type { CanvasBounds, CanvasTransform } from './viewport.js';
import { sectionLayouts } from './sections.js';
import { useViewport, viewportPreferenceKey } from './useViewport.js';
export interface InfiniteCanvasProps {
  store: StudioStore; state: StudioState; selectedArtboardId?: string | undefined;
  onSelectArtboard?: ((id: string) => void) | undefined; onOpenProperties?: (() => void) | undefined;
  dockOpen?: boolean | undefined;
  onReviewBrief?: (() => void) | undefined;
  onPreview?: ((id: string, mode: 'canvas' | 'fullscreen') => void) | undefined;
}
export function InfiniteCanvas({ store, state, selectedArtboardId, onSelectArtboard, onOpenProperties, onPreview, onReviewBrief, dockOpen = false }: InfiniteCanvasProps) {
  const host = useRef<HTMLDivElement>(null); const world = useRef<HTMLDivElement>(null);
  const preferenceKey = state.projectHash && state.manifest ? viewportPreferenceKey(state.projectHash, state.manifest.taskId) : undefined;
  const { view, current, setView, theme, setTheme, restored, pointerHandlers } = useViewport(host, world, preferenceKey, () => store.select([]));
  const [focus, setFocus] = useState<string>();
  const previous = useRef<CanvasTransform | undefined>(undefined);
  const [temporary, setTemporary] = useState<{ id: string; x: number; y: number }>();
  const [guides, setGuides] = useState<SnapGuide[]>([]);
  const boardDrag = useRef<{ id: string; x: number; y: number; startX: number; startY: number } | undefined>(undefined);
  const sections = sectionLayouts(state.manifest, state.artboards, view.zoom);
  const layouts = sections.flatMap(section => section.boards);
  const layoutsRef = useRef(layouts); layoutsRef.current = layouts;
  const selected = selectedArtboardId ?? state.active?.id;
  const initiallyFitted = useRef<string | undefined>(undefined);
  const notes = useRef<HTMLDivElement>(null);
  const noteOrigin = layouts.length ? { x: Math.max(...layouts.map(board => board.x + board.width)) + 32, y: Math.min(...layouts.map(board => board.y)) } : undefined;
  const fit = (all: boolean) => {
    const candidates = all ? layouts : layouts.filter(board => board.id === selected);
    if (!host.current || !candidates.length) return;
    const headings = [...(world.current?.querySelectorAll<HTMLElement>('.dc-sectionhead') ?? [])].map(element => ({ id: element.dataset.dcSection, rect: element.getBoundingClientRect() }));
    const noteBounds: CanvasBounds[] = [];
    if (all && notes.current && noteOrigin) {
      const anchor = notes.current.getBoundingClientRect();
      // Actual rotated/wrapped DOM extents, expressed relative to the note home.
      for (const note of notes.current.querySelectorAll<HTMLElement>('.dc-postit')) {
        const rect = note.getBoundingClientRect();
        noteBounds.push({ x: (rect.x - anchor.x) / view.zoom, y: (rect.y - anchor.y) / view.zoom, width: rect.width / view.zoom, height: rect.height / view.zoom });
      }
    }
    const sceneAt = (zoom: number) => {
      const sectionsAt = sectionLayouts(state.manifest, state.artboards, zoom); const boards = sectionsAt.flatMap(section => section.boards);
      const scene: CanvasBounds[] = all ? [...boards] : boards.filter(board => board.id === selected);
      if (all) {
        for (const section of sectionsAt) { const heading = headings.find(item => item.id === section.id); if (heading) scene.push({ x: section.x, y: section.y, width: heading.rect.width / zoom, height: heading.rect.height / zoom }); }
        const origin = { x: Math.max(...boards.map(board => board.x + board.width)) + 32, y: Math.min(...boards.map(board => board.y)) };
        for (const note of noteBounds) scene.push({ ...note, x: origin.x + note.x, y: origin.y + note.y });
      }
      return scene.reduce<CanvasBounds>((bounds, item) => {
        const x = Math.min(bounds.x, item.x); const y = Math.min(bounds.y, item.y);
        return { x, y, width: Math.max(bounds.x + bounds.width, item.x + item.width) - x, height: Math.max(bounds.y + bounds.height, item.y + item.height) - y };
      }, scene[0]!);
    };
    const hostRect = host.current.getBoundingClientRect();
    const chrome = host.current.closest('.studio-workspace')?.querySelectorAll<HTMLElement>('.studio-title-capsule,.canvas-tools') ?? [];
    const obscuredTop = [...chrome].reduce((bottom, element) => {
      const rect = element.getBoundingClientRect();
      return rect.width && rect.height && rect.right > hostRect.left && rect.left < hostRect.right && rect.top < hostRect.bottom && rect.bottom > hostRect.top ? Math.max(bottom, Math.min(hostRect.height, rect.bottom - hostRect.top)) : bottom;
    }, 0);
    const viewport = { width: host.current.clientWidth, height: Math.max(1, host.current.clientHeight - obscuredTop) };
    // Section reflow depends on inverse zoom. Solve against the final layout,
    // rather than fitting stale bounds and clipping the lower rows afterwards.
    let low = .1; let high = 8;
    for (let step = 0; step < 32; step++) { const zoom = (low + high) / 2; const bounds = sceneAt(zoom); if (bounds.width * zoom <= viewport.width - 64 && bounds.height * zoom <= viewport.height - 64) low = zoom; else high = zoom; }
    const bounds = sceneAt(low); const fitted = { zoom: low, x: (viewport.width - bounds.width * low) / 2 - bounds.x * low, y: (viewport.height - bounds.height * low) / 2 - bounds.y * low };
    setView({ ...fitted, y: fitted.y + obscuredTop });
  };
  useEffect(() => {
    if (preferenceKey && initiallyFitted.current !== preferenceKey && layouts.length && layouts.every(board => state.artboards[board.id])) { initiallyFitted.current = preferenceKey; if (!restored.current) fit(true); }
  }, [state.manifest, state.artboards]);
  const previousFocus = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const entering = previousFocus.current !== focus; previousFocus.current = focus;
    const element = host.current; if (!focus || !element) return;
    const board = layoutsRef.current.find(board => board.id === focus); if (!board) return;
    const fitFocused = () => {
      const current = layoutsRef.current.find(board => board.id === focus); if (!current) return;
      const fitted = fitBounds(current, { width: element.clientWidth, height: Math.max(1, element.clientHeight - 120) }, 40);
      setView({ ...fitted, y: fitted.y + 88 });
    };
    // React has committed the dock width before this layout read. A new focus
    // fits once; toggling its dock only recenters the existing manual zoom.
    if (entering) fitFocused();
    else setView(value => ({ ...value, x: element.clientWidth / 2 - (board.x + board.width / 2) * value.zoom }));
    // A real browser/webview resize refits the focused board to its new bounds.
    window.addEventListener('resize', fitFocused);
    return () => window.removeEventListener('resize', fitFocused);
  }, [focus, dockOpen]);
  const changeZoom = (zoom: number) => setView(value => zoomAt(value, { x: (host.current?.clientWidth ?? 0) / 2, y: (host.current?.clientHeight ?? 0) / 2 }, zoom));
  const select = (id: string) => { onSelectArtboard?.(id); if (state.active?.id !== id) void store.activate(id); };
  const focusBoard = (id: string) => {
    const board = layouts.find(board => board.id === id); if (!board || !host.current) return;
    if (!previous.current) previous.current = { ...current.current };
    setFocus(id); select(id);
  };
  const exitFocus = () => { setFocus(undefined); if (previous.current) setView(previous.current); previous.current = undefined; };
  useLayoutEffect(() => {
    // Tree/variant navigation clears active while fetching. Follow only its
    // successful destination, keeping the original overview for Exit focus.
    if (focus && state.active && state.active.id !== focus) setFocus(state.active.id);
  }, [state.active?.id]);
  useEffect(() => {
    if (!focus) return;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof HTMLIFrameElement ? event.target.contentDocument?.activeElement : event.target as Element | null;
      // These layers own their keys, including Escape. An unhandled Escape
      // elsewhere still restores focus even when a toolbar button has focus.
      if (target?.closest('.studio-dock,[role=dialog],[role=menu]')) return;
      if (event.key === 'Escape') { event.preventDefault(); exitFocus(); return; }
      if (event.defaultPrevented || target?.closest('input,textarea,select,button,summary,a,[contenteditable=true],.studio-chrome')) return;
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
  const snap = (id: string, x: number, y: number) => {
    const document = state.artboards[id]!;
    return snapArtboard({ x, y, width: document.width, height: document.height }, layouts.filter(board => board.id !== id), 5 / view.zoom);
  };
  const cancelMove = () => { if (boardDrag.current) { boardDrag.current = undefined; setTemporary(undefined); setGuides([]); store.cancel(); } };
  return <section className={`studio-canvas dc-canvas${focus ? ' dc-focus-mode' : ''}`} data-theme={theme} aria-label="Design canvas">
    <CanvasToolbar zoom={view.zoom} onZoom={changeZoom} onFit={fit} theme={theme} onTheme={setTheme} />
    {focus && <div className="dc-focus-controls"><button onClick={() => { const index = layouts.findIndex(board => board.id === focus); const next = layouts[(index - 1 + layouts.length) % layouts.length]; if (next) focusBoard(next.id); }} aria-label="Previous artboard">←</button><span>{state.artboards[focus]?.name}</span><button onClick={() => { const index = layouts.findIndex(board => board.id === focus); const next = layouts[(index + 1) % layouts.length]; if (next) focusBoard(next.id); }} aria-label="Next artboard">→</button><button onClick={exitFocus}>Exit focus</button></div>}
    <div ref={host} className="canvas-viewport" {...pointerHandlers}>
      <div ref={world} className="canvas-world">
        <div aria-hidden="true" className="dc-world-grid" style={{ backgroundImage: `url("data:image/svg+xml,${encodeURIComponent(`<svg width='120' height='120' xmlns='http://www.w3.org/2000/svg'><path d='M120 0H0v120' fill='none' stroke='${theme === 'dark' ? 'rgba(255,255,255,.06)' : 'rgba(0,0,0,.06)'}' stroke-width='1'/></svg>`)}")` }} />
        {!focus && sections.map(section => <div key={section.id} data-dc-section={section.id} className="dc-sectionhead" style={{ left: section.x, top: section.y }}>
          {sections.length === 1 ? <><TaskName name={state.manifest!.name} store={store} pending={state.pending || state.manifest!.readOnly === true} className="dc-title" /><div className="dc-subtitle">{section.subtitle}</div></> : <><div className="dc-title">{section.title}</div><TaskName name={state.manifest!.name} store={store} pending={state.pending || state.manifest!.readOnly === true} className="dc-subtitle" /></>}
        </div>)}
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
        {!focus && noteOrigin && <div ref={notes} className="dc-notes-anchor" style={{ left: noteOrigin.x, top: noteOrigin.y }}><BriefNotes assumptions={state.brief?.contentAssumptions ?? []} /></div>}
        {guides.map(guide => <div key={guide.axis} data-testid="artboard-snap-guide" aria-hidden="true" style={{ position: 'absolute', pointerEvents: 'none', background: '#e348a0', zIndex: 5, ...(guide.axis === 'x' ? { left: guide.position, top: -1000, width: 1 / view.zoom, height: 4000 } : { top: guide.position, left: -1000, height: 1 / view.zoom, width: 4000 }) }} />)}
      </div>
    </div>
    {!layouts.length && <div className="canvas-state">{!state.manifest ? <><h1>{state.error ? 'Unable to open this design' : 'Opening design…'}</h1><p>{state.error ? 'Check the local connection and reopen the design session.' : 'Loading your local task and artboards.'}</p></> : state.briefConfirmed ? <><h1>Your canvas is ready</h1><p>Create an artboard from Properties to start this confirmed brief.</p></> : <><h1>Review your design brief</h1><p>Confirm the brief in your agent conversation before generating artboards.</p><button onClick={onReviewBrief}>Review brief</button></>}</div>}
  </section>;
}

function TaskName({ name, store, pending, className }: { name: string; store: StudioStore; pending: boolean; className: string }) {
  const editor = useRef<HTMLDivElement>(null);
  // Disabling a focused contenteditable can remove focus without a blur event.
  useLayoutEffect(() => { if (pending && editor.current) editor.current.textContent = store.state.manifest?.name ?? name; }, [name, pending, store]);
  return <div ref={editor} className={`${className} dc-editable`} contentEditable={!pending} aria-readonly={pending} suppressContentEditableWarning role="textbox" aria-label="Task title" onBlur={async event => {
    const element = event.currentTarget; const value = element.textContent?.trim() ?? '';
    const restoreCanonical = () => { element.textContent = store.state.manifest?.name ?? name; };
    // The canonical title remains visible while the guarded transaction runs.
    // A skipped/failed commit must never strand rejected contenteditable text.
    restoreCanonical();
    if (value && value !== name && !pending && !store.state.pending) { await store.execute([{ type: 'task.rename', name: value }]); restoreCanonical(); }
  }} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); } if (event.key === 'Escape') { event.preventDefault(); event.currentTarget.textContent = name; event.currentTarget.blur(); } }}>{name}</div>;
}
