import type { CanvasPresentation } from '../panels/ExportPanel.js';
import { CanvasItems } from './CanvasItems.js';
import type { CanvasTool } from './canvas-tools.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { publishView, stopPublishingView } from '../state/studio-store.js';
import { visibleFrameRect } from '../annotations/hit-test.js';
import type { StudioStore, StudioState } from '../state/studio-store.js';
import { ArtboardEditor } from '../editor/ArtboardEditor.js';
import { VirtualArtboard } from './VirtualArtboard.js';
import { ArtboardFrame } from './ArtboardFrame.js';
import { TaskName, VariantName } from './InlineLabel.js';
import { BriefNotes } from './BriefNotes.js';
import { CanvasToolbar } from './CanvasToolbar.js';
import { useArtboardDrag } from './useArtboardDrag.js';
import { zoomAt } from './viewport.js';
import type { CanvasBounds } from './viewport.js';
import { sectionLayouts } from './sections.js';
import { useViewport, viewportPreferenceKey } from './useViewport.js';
export interface InfiniteCanvasProps {
  onPresentation?: ((presentation: CanvasPresentation) => void) | undefined;
  store: StudioStore; state: StudioState; selectedArtboardId?: string | undefined;
  onBackgroundDismiss?: (() => void) | undefined;
  onSelectArtboard?: ((id: string) => void) | undefined;
  onToggleProperties?: (() => void) | undefined; dockOpen?: boolean | undefined; tool?: CanvasTool; onTool?: ((tool: CanvasTool) => void) | undefined; onExport?: ((id: string) => void) | undefined;
  onReviewBrief?: (() => void) | undefined; onFocus?: ((id: string) => void) | undefined;
  onPreview?: ((id: string, mode: 'canvas' | 'fullscreen') => void) | undefined;
}
export function InfiniteCanvas({ store, state, selectedArtboardId, onSelectArtboard, onBackgroundDismiss, onPreview, onReviewBrief, dockOpen = false, tool = 'select', onTool = () => {}, onExport, onFocus, onToggleProperties, onPresentation }: InfiniteCanvasProps) {
  const host = useRef<HTMLDivElement>(null); const world = useRef<HTMLDivElement>(null);
  const preferenceKey = state.projectHash && state.manifest ? viewportPreferenceKey(state.projectHash, state.manifest.taskId) : undefined;
  const activeSeen = useRef<string | undefined>(undefined);
  const [explicit, setExplicit] = useState<string>();
  useEffect(() => { if (dockOpen && state.active) setExplicit(state.active.id); }, [dockOpen]);
  useEffect(() => { if (state.active) { if (activeSeen.current && activeSeen.current !== state.active.id) setExplicit(state.active.id); activeSeen.current = state.active.id; } }, [state.active?.id]);
  const { view, current, setView, theme, setTheme, restored, pointerHandlers } = useViewport(host, world, preferenceKey, () => { setExplicit(undefined); if (onBackgroundDismiss) onBackgroundDismiss(); else store.select([]); }, tool === 'hand');
  useLayoutEffect(() => { onPresentation?.({ theme, zoom: view.zoom }); }, [theme, view.zoom, onPresentation]);
  const sections = sectionLayouts(state.manifest, state.artboards, view.zoom);
  const layouts = sections.flatMap(section => section.boards);
  const drag = useArtboardDrag(store, state, layouts, view.zoom);
  const selected = state.selectedCanvasItemIds.length ? undefined : selectedArtboardId ?? explicit ?? (state.selected.length ? state.active?.id : undefined);
  const initiallyFitted = useRef<string | undefined>(undefined);
  const notes = useRef<HTMLDivElement>(null);
  const noteOrigin = layouts.length ? { x: Math.max(...layouts.map(board => board.x + board.width)) + 32, y: Math.min(...layouts.map(board => board.y)) } : undefined;
  const fit = (all: boolean) => {
    const selectedItems = !all && state.selectedCanvasItemIds.length > 0;
    const candidates = all ? layouts : layouts.filter(board => board.id === (selected ?? state.active?.id));
    if (!host.current || (!candidates.length && !(state.manifest?.canvasItems?.length && (all || selectedItems)))) return;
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
    const itemBounds: CanvasBounds[] = all || selectedItems ? [...(world.current?.querySelectorAll<HTMLElement>('[data-canvas-item]') ?? [])].filter(element => all || state.selectedCanvasItemIds.includes(element.dataset.canvasItem!)).map(element => { const rect = element.getBoundingClientRect(); const home = world.current!.getBoundingClientRect(); return { x: (rect.x - home.x) / view.zoom, y: (rect.y - home.y) / view.zoom, width: rect.width / view.zoom, height: rect.height / view.zoom }; }) : [];
    const sceneAt = (zoom: number) => {
      const sectionsAt = sectionLayouts(state.manifest, state.artboards, zoom); const boards = sectionsAt.flatMap(section => section.boards);
      const scene: CanvasBounds[] = all ? [...boards, ...itemBounds] : selectedItems ? itemBounds : boards.filter(board => board.id === (selected ?? state.active?.id));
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
    if (preferenceKey && initiallyFitted.current !== preferenceKey && (layouts.length || state.manifest?.canvasItems?.length) && layouts.every(board => state.artboards[board.id])) { initiallyFitted.current = preferenceKey; if (!restored.current) fit(true); }
  }, [state.manifest, state.artboards]);
  useEffect(() => () => stopPublishingView(store), [store]);
  useEffect(() => {
    if (!host.current || !state.manifest) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    const publish = () => { clearTimeout(timer); timer = setTimeout(() => {
      if (disposed || !host.current) return;
      const visibleArtboardIds = [...host.current.querySelectorAll<HTMLElement>('article[data-dc-artboard]')].filter(article => {
        const frame = article.querySelector('iframe'); if (frame) return !!visibleFrameRect(frame);
        const rect = article.getBoundingClientRect(); const viewport = host.current!.getBoundingClientRect();
        return rect.right > Math.max(0, viewport.left) && rect.left < Math.min(window.innerWidth, viewport.right) && rect.bottom > Math.max(0, viewport.top) && rect.top < Math.min(window.innerHeight, viewport.bottom);
      }).map(article => article.dataset.dcArtboard!);
      void publishView(store, { visibleArtboardIds });
    }, 150); };
    publish(); const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(publish); observer?.observe(host.current);
    const mutations = new MutationObserver(publish); if (world.current) mutations.observe(world.current, { attributes: true, attributeFilter: ['style'] });
    window.addEventListener('resize', publish); host.current.addEventListener('load', publish, true);
    const element = host.current;
    return () => { disposed = true; clearTimeout(timer); observer?.disconnect(); mutations.disconnect(); window.removeEventListener('resize', publish); element.removeEventListener('load', publish, true); };
  }, [store, state.manifest, state.active?.id, state.selected, state.selectedCanvasItemIds, state.pending, state.textDraftDirty, view, dockOpen]);
  const changeZoom = (zoom: number) => setView(value => zoomAt(value, { x: (host.current?.clientWidth ?? 0) / 2, y: (host.current?.clientHeight ?? 0) / 2 }, zoom));
  const select = (id: string) => { if (tool !== 'select') return; setExplicit(id); onSelectArtboard?.(id); if (state.active?.id !== id) void store.activate(id); };
  return <section className={`studio-canvas dc-canvas${tool === 'hand' ? ' dc-hand-tool' : ''}`} data-theme={theme} aria-label="Design canvas">
    <CanvasToolbar selected={!!selected} dockOpen={dockOpen} onProperties={onToggleProperties} onPreview={onPreview} state={state} zoom={view.zoom} onZoom={changeZoom} onFit={fit} theme={theme} onTheme={setTheme} />
    <div ref={host} className="canvas-viewport" {...pointerHandlers}>
      <div ref={world} className="canvas-world">
        <div aria-hidden="true" className="dc-world-grid" style={{ backgroundImage: `url("data:image/svg+xml,${encodeURIComponent(`<svg width='120' height='120' xmlns='http://www.w3.org/2000/svg'><path d='M120 0H0v120' fill='none' stroke='${theme === 'dark' ? 'rgba(255,255,255,.06)' : 'rgba(0,0,0,.06)'}' stroke-width='1'/></svg>`)}")` }} />
        {sections.map(section => <div key={section.id} data-dc-section={section.id} className="dc-sectionhead" style={{ left: section.x, top: section.y }}>
          {sections.length === 1 ? <><TaskName name={state.manifest!.name} store={store} pending={state.pending || state.manifest!.readOnly === true} className="dc-title" /><VariantName name={section.subtitle} variantId={section.id} store={store} pending={state.pending || state.manifest!.readOnly === true} className="dc-subtitle" /></> : <><VariantName name={section.title} variantId={section.id} store={store} pending={state.pending || state.manifest!.readOnly === true} className="dc-title" /><TaskName name={state.manifest!.name} store={store} pending={state.pending || state.manifest!.readOnly === true} className="dc-subtitle" /></>}
        </div>)}
        {layouts.map(layout => {
          const document = state.artboards[layout.id]; const board = state.manifest!.variants.flatMap(variant => variant.artboards).find(board => board.id === layout.id)!;
          const base = drag.preview?.homes.find(home => home.id === board.id) ?? layout; const position = drag.preview?.positions[board.id];
          return <ArtboardFrame key={board.id} {...layout} x={base.x} y={base.y} resetting={drag.resetting} offsetX={(position?.x ?? layout.x) - base.x} offsetY={(position?.y ?? layout.y) - base.y} pending={state.pending} dragging={drag.preview?.id === board.id && drag.preview.active} name={board.name} selected={selected === board.id} onSelect={() => select(board.id)} onFocus={() => onFocus?.(board.id)}
            currentName={() => store.state.artboards[board.id]?.name ?? board.name}
            onRename={name => { const current = store.state.artboards[board.id]; return current ? store.execute([{ type: 'artboard.replace', artboard: { ...current, name } }]) : Promise.resolve(false); }}
            onExport={onExport ? () => onExport(board.id) : undefined}
            onMoveStart={event => drag.start(board.id, event)} onMove={drag.move} onMoveEnd={drag.end} onMoveCancel={drag.cancel}>
            {state.active?.id === board.id ? <ArtboardEditor document={state.active} store={store} selected={state.selected} /> : <VirtualArtboard document={document} name={board.name} width={layout.width} height={layout.height} url={`${store.client.projectionUrl(board.id)}?revision=${state.projectionVersions[board.id] ?? 0}`} activate={() => select(board.id)} />}
          </ArtboardFrame>;
        })}
        <CanvasItems store={store} state={state} tool={tool} onTool={onTool} world={world} viewport={current} onArtboard={id => { setExplicit(id); onSelectArtboard?.(id); }} dark={theme === 'dark'} />
        {noteOrigin && <div ref={notes} className="dc-notes-anchor" style={{ left: noteOrigin.x, top: noteOrigin.y }}><BriefNotes assumptions={state.brief?.contentAssumptions ?? []} /></div>}
        {drag.guides.map(guide => <div key={guide.axis} data-testid="artboard-snap-guide" aria-hidden="true" style={{ position: 'absolute', pointerEvents: 'none', background: '#e348a0', zIndex: 5, ...(guide.axis === 'x' ? { left: guide.position, top: -1000, width: 1 / view.zoom, height: 4000 } : { top: guide.position, left: -1000, height: 1 / view.zoom, width: 4000 }) }} />)}
      </div>
    </div>
    {!layouts.length && !state.manifest?.canvasItems?.length && tool === 'select' && !state.textDraftDirty && <div className="canvas-state">{!state.manifest ? <><h1>{state.error ? 'Unable to open this design' : 'Opening design…'}</h1><p>{state.error ? 'Check the local connection and reopen the design session.' : 'Loading your local task and artboards.'}</p></> : state.briefConfirmed ? <><h1>Your canvas is ready</h1><p>Choose the Artboard tool (A) to start this confirmed brief.</p></> : <><h1>Review your design brief</h1><p>Confirm the brief in your agent conversation before generating artboards.</p><button onClick={onReviewBrief}>Review brief</button></>}</div>}
  </section>;
}
