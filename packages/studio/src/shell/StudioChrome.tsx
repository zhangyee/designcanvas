import { useEffect, useRef, useState } from 'react';
import type { StudioStore, StudioState } from '../state/studio-store.js';
import { StatusBar } from '../panels/StatusBar.js';
import { ExportPanel } from '../panels/ExportPanel.js';
import { VariantsPanel } from '../panels/VariantsPanel.js';
import { SnapshotsPanel } from '../panels/SnapshotsPanel.js';
export function StudioChrome({ store, state, onProperties, dockOpen, onPreview }: {
  store: StudioStore; state: StudioState; onProperties: () => void; dockOpen: boolean; onPreview: (id: string, mode: 'canvas' | 'fullscreen') => void;
}) {
  const [menu, setMenu] = useState<'task' | 'versions' | 'export' | 'play'>();
  const invoker = useRef<HTMLElement | null>(null); const panel = useRef<HTMLDivElement>(null);
  const close = () => { setMenu(undefined); invoker.current?.focus(); };
  const open = (next: typeof menu, target: HTMLElement) => { invoker.current = target; setMenu(previous => previous === next ? undefined : next); };
  useEffect(() => {
    if (!menu) return;
    panel.current?.querySelector<HTMLElement>('button,input,select')?.focus();
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); } };
    const outside = (event: PointerEvent) => { if (event.target instanceof Node && !panel.current?.contains(event.target) && !invoker.current?.contains(event.target)) setMenu(undefined); };
    window.addEventListener('keydown', key, true); window.addEventListener('pointerdown', outside);
    return () => { window.removeEventListener('keydown', key, true); window.removeEventListener('pointerdown', outside); };
  }, [menu]);
  const blocked = state.pending || !!state.manifest?.readOnly;
  return <div className="studio-chrome">
    <div className="studio-title-capsule">
      <button className="studio-task-title" aria-label="Task menu" aria-expanded={menu === 'task'} onClick={event => open('task', event.currentTarget)}><strong>{state.manifest?.name ?? 'Loading session…'}</strong><span aria-hidden="true">⌄</span></button>
      <span className="chrome-divider" />
      <button aria-label="Undo" title="Undo" disabled={!state.canUndo || blocked} onClick={() => { void store.undo(); }}>↶</button>
      <button aria-label="Redo" title="Redo" disabled={!state.canRedo || blocked} onClick={() => { void store.redo(); }}>↷</button>
      <button aria-label="Properties" title="Properties" aria-expanded={dockOpen} onClick={onProperties}>☷</button>
      <button aria-label="Preview prototype" title="Play" aria-expanded={menu === 'play'} disabled={!state.active || blocked} onClick={event => open('play', event.currentTarget)}>▷</button>
      <button aria-label="Export" title="Export" aria-expanded={menu === 'export'} disabled={!state.active || blocked} onClick={event => open('export', event.currentTarget)}>↓</button>
      <StatusBar state={state} />
    </div>
    {menu && <div ref={panel} className={`studio-popover studio-popover-${menu}`} role="dialog" aria-label={menu === 'task' ? 'Task actions' : menu === 'play' ? 'Play options' : menu === 'export' ? 'Export design' : 'Design versions'}>
      {menu === 'task' && <><div className="popover-heading">{state.manifest?.name}</div><button onClick={() => { setMenu(undefined); onProperties(); }}>Artboards and layers</button><button aria-label="Versions" onClick={() => setMenu('versions')}>Versions <span>Variants & snapshots</span></button><button onClick={() => setMenu('export')}>Export design</button></>}
      {menu === 'versions' && <><div className="popover-heading">Versions<button aria-label="Close versions" onClick={close}>×</button></div><VariantsPanel store={store} state={state} /><SnapshotsPanel store={store} state={state} /></>}
      {menu === 'export' && <><div className="popover-heading">Export design<button aria-label="Close export" onClick={close}>×</button></div><ExportPanel store={store} state={state} /></>}
      {menu === 'play' && <>{(['canvas', 'fullscreen'] as const).map(mode => <button key={mode} onClick={() => { if (state.active) onPreview(state.active.id, mode); setMenu(undefined); }}>{mode === 'canvas' ? 'Play on canvas' : 'Play full screen'}</button>)}</>}
    </div>}
  </div>;
}
