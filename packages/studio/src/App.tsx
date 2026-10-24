import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { LayerClipboard } from './editor/commands.js';
import { createStudioClient } from './api/client.js';
import type { StudioClient } from './api/client.js';
import { StudioStore } from './state/studio-store.js';
import { subscribeEvents } from './sync/events.js';
import { FocusOverlay } from './canvas/FocusOverlay.js';
import { InfiniteCanvas } from './canvas/InfiniteCanvas.js';
import { BriefReview } from './shell/BriefReview.js';
import { StudioChrome } from './shell/StudioChrome.js';
import { StudioDock } from './shell/StudioDock.js';
import type { DockTab } from './shell/StudioDock.js';
import { Preview } from './prototype/Preview.js';
import { registerAnnotationSurface } from './annotations/surface.js';
import type { AnnotationAdapter } from './annotations/surface.js';
import type { Region } from './annotations/hit-test.js';
import type { CommentAnchorV1 } from '@designcanvas/core';
import { createLocalCommentHost } from './comments/local-host.js';
import { CommentMode, CommentTargets } from './comments/CommentMode.js';
const defaultClient = createStudioClient();
export function App({ client = defaultClient, annotationAdapter }: { client?: StudioClient; annotationAdapter?: AnnotationAdapter }) {
  const store = useMemo(() => new StudioStore(client), [client]);
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  const commentHost = useMemo(() => createLocalCommentHost(client), [client]);
  const [commentMode, setCommentMode] = useState(false);
  const [commentAnchor, setCommentAnchor] = useState<CommentAnchorV1>();
  const [commentBase, setCommentBase] = useState(0);
  const [commentHover, setCommentHover] = useState<Region>();
  const [commentNotice, setCommentNotice] = useState('');
  const onHover = useCallback((region: Region | undefined) => setCommentHover(previous => JSON.stringify(previous) === JSON.stringify(region) ? previous : region), []);
  const anchorOpen = useRef(false);
  const onAnchor = useCallback((anchor: CommentAnchorV1) => { if (anchorOpen.current) { setCommentNotice('Finish or cancel the current comment before choosing another anchor.'); return; } anchorOpen.current = true; setCommentBase(commentHost.snapshot().revision); setCommentAnchor(anchor); setCommentNotice(''); }, [commentHost]);
  const clearAnchor = () => { anchorOpen.current = false; setCommentAnchor(undefined); setCommentNotice(''); };
  const [tool, setTool] = useState<'select' | 'hand'>('select'); const [exportRequest, setExportRequest] = useState(0);
  const [reviewBrief, setReviewBrief] = useState(false);
  const [clipboard, setClipboard] = useState<LayerClipboard>();
  const [dockOpen, setDockOpen] = useState(false); const [tab, setTab] = useState<DockTab>('properties');
  const [focusId, setFocusId] = useState<string>(); const [focusRoot, setFocusRoot] = useState<HTMLDivElement | null>(null); const focusInvoker = useRef<HTMLElement | null>(null);
  const [preview, setPreview] = useState<{ id: string; mode: 'canvas' | 'fullscreen' }>();
  const shell = useRef<HTMLElement>(null); const invoker = useRef<HTMLElement | null>(null); const previewInvoker = useRef<HTMLElement | null>(null);
  const selectionIdentity = JSON.stringify([state.active?.id, state.selected]);
  const selectionSeen = useRef(selectionIdentity); const revealSelection = useRef(false);
  const dismissSelection = useRef(false);
  const openProperties = () => { invoker.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setTab('properties'); setDockOpen(true); requestAnimationFrame(() => shell.current?.querySelector<HTMLElement>('[role=tab][aria-selected=true]')?.focus()); };
  const closeProperties = () => { setDockOpen(false); requestAnimationFrame(() => { const target = invoker.current?.isConnected ? invoker.current : shell.current?.querySelector<HTMLElement>('button[aria-label="Task menu"]'); target?.focus(); }); };
  const dismissProperties = () => {
    revealSelection.current = false; setDockOpen(false);
    // The explicit blur can start a canonical save before this callback. Honor
    // its pending guard, then clear through the existing selection interface.
    dismissSelection.current = store.state.pending;
    if (!dismissSelection.current) store.select([]);
  };
  const openFocus = (id: string) => { if (store.state.pending) return; focusInvoker.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setFocusId(id); };
  const closeFocus = () => { setFocusId(undefined); requestAnimationFrame(() => { const target = focusInvoker.current?.isConnected ? focusInvoker.current : shell.current?.querySelector<HTMLElement>('button[aria-label="Task menu"]'); target?.focus(); }); };
  const openPreview = (id: string, mode: 'canvas' | 'fullscreen') => { if (store.state.pending) return; previewInvoker.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setPreview({ id, mode }); };
  useEffect(() => {
    if (dismissSelection.current) {
      revealSelection.current = false;
      if (!state.pending) { dismissSelection.current = false; store.select([]); }
      return;
    }
    if (selectionSeen.current !== selectionIdentity) { selectionSeen.current = selectionIdentity; revealSelection.current = !!state.selected.length; }
    if (!revealSelection.current || state.pending) return;
    // Selection begins on mousedown. Keep the viewport stable until Moveable
    // has finished that gesture before revealing a dock that changes its width.
    const frame = requestAnimationFrame(() => { if (!store.state.pending) { revealSelection.current = false; setDockOpen(true); setTab('properties'); } });
    return () => cancelAnimationFrame(frame);
  }, [selectionIdentity, state.pending, store]);
  useEffect(() => {
    if (!dockOpen || preview || focusId) return;
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); closeProperties(); } };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [dockOpen, preview, focusId]);
  useLayoutEffect(() => { const adapter = annotationAdapter; const root = focusId ? focusRoot : shell.current; if (root && adapter) return registerAnnotationSurface(root, store.snapshot, adapter); }, [store, annotationAdapter, !!focusId, focusRoot]);
  useEffect(() => { let closed = false; let unsubscribe = () => {}; void store.load().then(() => { if (!closed && store.state.manifest && !store.state.manifest.readOnly) unsubscribe = subscribeEvents(store); }); return () => { closed = true; unsubscribe(); }; }, [store]);
  const commentContext = useMemo(() => shell.current ? { shell: shell.current, state: store.snapshot, onAnchor, onHover } : undefined, [store, onAnchor, onHover, state.manifest?.taskId]);
  return <CommentTargets.Provider value={commentMode && !preview && !focusId ? commentContext : undefined}><main ref={shell} inert={!!focusId} className={`studio-shell${dockOpen && !state.manifest?.readOnly ? ' studio-dock-open' : ''}`}>
    <div className="studio-workspace" inert={!!preview}>
      {state.manifest?.readOnly ? <section className="studio-canvas readonly-canvas" aria-label="Read-only design"><p role="alert">{state.manifest.upgradeNotice}</p>{state.manifest.variants.flatMap(variant => variant.artboards).map(board => <article key={board.id}><h2>{board.name}</h2><iframe title={`Read-only: ${board.name}`} src={client.projectionUrl(board.id)} sandbox="allow-same-origin" style={{ width: '100%', height: 600, border: 0 }} /></article>)}</section> : <InfiniteCanvas onBackgroundDismiss={dismissProperties} onToggleProperties={() => { if (dockOpen) { invoker.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; closeProperties(); } else openProperties(); }} onFocus={openFocus} tool={tool} onExport={async id => { if (store.state.active?.id !== id) await store.activate(id); setExportRequest(value => value + 1); }} store={store} state={state} dockOpen={dockOpen} onReviewBrief={() => setReviewBrief(true)} onSelectArtboard={() => { store.select([]); setDockOpen(true); setTab('properties'); }} onOpenProperties={openProperties} onPreview={openPreview} />}
      {state.manifest && !state.manifest.readOnly && <button className="comments-toggle" aria-label="Comments" aria-pressed={commentMode} onClick={() => { if (store.state.textDraftDirty || store.state.pending) { store.fail(new Error('Finish saving the design before commenting.')); return; } if (anchorOpen.current) return; store.select([]); setDockOpen(false); setTool('select'); setCommentMode(value => !value); }}>Comments</button>}
      <StudioChrome tool={tool} onTool={value => { if (anchorOpen.current) { setCommentNotice('Finish or cancel the current comment before changing tools.'); return; } setCommentMode(false); setTool(value); }} exportRequest={exportRequest} store={store} state={state} dockOpen={dockOpen} onProperties={() => { if (dockOpen) closeProperties(); else openProperties(); }} onPreview={openPreview} />
    </div>
    {dockOpen && !state.manifest?.readOnly && <StudioDock inert={!!preview} store={store} state={state} tab={tab} onTabChange={setTab} onClose={closeProperties} clipboard={clipboard} setClipboard={setClipboard} />}
    {state.manifest?.taskId && !state.manifest.readOnly && commentContext && <CommentMode enabled={commentMode && !preview && !focusId} host={commentHost} taskId={state.manifest.taskId} context={commentContext} anchor={commentAnchor} baseRevision={commentBase} hover={commentHover} notice={commentNotice} onClearAnchor={clearAnchor} onClose={() => { if (!anchorOpen.current) setCommentMode(false); else setCommentNotice('Finish or cancel the current comment before closing.'); }} />}
    {reviewBrief && <BriefReview brief={state.brief} onClose={() => setReviewBrief(false)} />}
    {focusId && <FocusOverlay store={store} state={state} focusedId={focusId} onFocus={setFocusId} onClose={closeFocus} onRoot={setFocusRoot} />}
    {preview && <Preview store={store} state={state} start={preview.id} mode={preview.mode} close={() => { setPreview(undefined); requestAnimationFrame(() => { const target = previewInvoker.current?.isConnected ? previewInvoker.current : shell.current?.querySelector<HTMLElement>('.canvas-tools button[aria-label="Preview prototype"]') ?? shell.current?.querySelector<HTMLElement>('button[aria-label="Task menu"]'); target?.focus(); }); }} />}
  </main></CommentTargets.Provider>;
}
