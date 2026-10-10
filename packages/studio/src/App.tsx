import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { LayerClipboard } from './editor/commands.js';
import { createStudioClient } from './api/client.js';
import type { StudioClient } from './api/client.js';
import { StudioStore } from './state/studio-store.js';
import { subscribeEvents } from './sync/events.js';
import { InfiniteCanvas } from './canvas/InfiniteCanvas.js';
import { TaskNav } from './panels/TaskNav.js';
import { LayersPanel } from './panels/LayersPanel.js';
import { Inspector } from './panels/Inspector.js';
import { StatusBar } from './panels/StatusBar.js';
import { VariantsPanel } from './panels/VariantsPanel.js';
import { SnapshotsPanel } from './panels/SnapshotsPanel.js';
import { InteractionsPanel } from './prototype/InteractionsPanel.js';
import { Preview } from './prototype/Preview.js';
import { detectAnnotationAdapter, registerAnnotationSurface } from './annotations/surface.js';
import type { AnnotationAdapter } from './annotations/surface.js';
const defaultClient = createStudioClient();
export function App({ client = defaultClient, annotationAdapter }: { client?: StudioClient; annotationAdapter?: AnnotationAdapter }) {
  const store = useMemo(() => new StudioStore(client), [client]);
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  const [clipboard, setClipboard] = useState<LayerClipboard>();
  const [preview, setPreview] = useState<string>(); const shell = useRef<HTMLElement>(null);
  useEffect(() => { const adapter = annotationAdapter ?? detectAnnotationAdapter(window); if (shell.current && adapter) return registerAnnotationSurface(shell.current, store.snapshot, adapter); }, [store, annotationAdapter]);
  useEffect(() => { let closed = false; let unsubscribe = () => {}; void store.load().then(() => { if (!closed && store.state.manifest) unsubscribe = subscribeEvents(store); }); return () => { closed = true; unsubscribe(); }; }, [store]);
  return <main ref={shell} className="studio-shell">
    <header><strong>DesignCanvas</strong><span>{state.manifest?.name ?? 'Loading session…'}</span><button disabled={!state.canUndo || state.pending} onClick={() => { void store.undo(); }}>Undo</button><button disabled={!state.canRedo || state.pending} onClick={() => { void store.redo(); }}>Redo</button><button disabled={!state.active || state.pending} onClick={() => setPreview(state.active?.id)}>Preview prototype</button></header>
    <aside className="navigation"><TaskNav store={store} state={state} />{state.active && <LayersPanel document={state.active} selected={state.selected} select={ids => store.select(ids)} execute={ops => { void store.execute(ops); }} fail={error => store.fail(error)} disabled={state.pending} clipboard={clipboard} setClipboard={setClipboard} />}<InteractionsPanel store={store} state={state} /><VariantsPanel store={store} state={state} /><SnapshotsPanel store={store} state={state} /></aside>
    {preview ? <Preview store={store} state={state} start={preview} close={() => setPreview(undefined)} /> : <InfiniteCanvas store={store} state={state} />}
    {state.active ? <Inspector document={state.active} selected={state.selected} execute={ops => { void store.execute(ops); }} fail={error => store.fail(error)} disabled={state.pending} /> : <aside aria-label="Inspector" />}
    <StatusBar state={state} />
  </main>;
}
