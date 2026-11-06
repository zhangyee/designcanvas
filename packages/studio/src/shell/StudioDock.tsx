import { CanvasItemProperties } from '../panels/CanvasItemProperties.js';
import { useRef, useState } from 'react';
import type { StudioStore, StudioState } from '../state/studio-store.js';
import type { LayerClipboard } from '../editor/commands.js';
import { TaskNav } from '../panels/TaskNav.js';
import { LayersPanel } from '../panels/LayersPanel.js';
import { Inspector } from '../panels/Inspector.js';
import { ArtboardProperties } from '../panels/ArtboardProperties.js';
import { ProjectionCode } from '../panels/ProjectionCode.js';
import { InteractionsPanel } from '../prototype/InteractionsPanel.js';
export type DockTab = 'properties' | 'code' | 'tweaks';
export function StudioDock({ store, state, tab, onTabChange, onClose, clipboard, setClipboard, inert = false }: {
  inert?: boolean; store: StudioStore; state: StudioState; tab: DockTab; onTabChange: (tab: DockTab) => void; onClose: () => void; clipboard: LayerClipboard | undefined; setClipboard: (clipboard: LayerClipboard) => void;
}) {
  const dock = useRef<HTMLElement>(null);
  const [layerActionsOpen, setLayerActionsOpen] = useState(false);
  const item = state.manifest?.canvasItems?.find(item => state.selectedCanvasItemIds.includes(item.id));
  const execute = (ops: Parameters<StudioStore['execute']>[0]) => store.execute(ops);
  return <aside inert={inert} ref={dock} className="studio-dock" aria-label="Design properties">
    <div className="dock-header"><div role="tablist" aria-label="Editing panels">{(['properties', 'code', 'tweaks'] as const).map((name, index, tabs) => <button key={name} id={`dock-tab-${name}`} role="tab" aria-controls="dock-content" aria-selected={tab === name} tabIndex={tab === name ? 0 : -1} onClick={() => onTabChange(name)} onKeyDown={event => { if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); const next = tabs[(index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length]!; onTabChange(next); dock.current?.querySelector<HTMLElement>(`#dock-tab-${next}`)?.focus(); } }}>{name[0]!.toUpperCase() + name.slice(1)}</button>)}</div><button aria-label="Close properties" title="Close properties" onClick={onClose}>×</button></div>
    <div id="dock-content" role="tabpanel" aria-labelledby={`dock-tab-${tab}`} className="dock-content">
      {item ? <CanvasItemProperties item={item} store={store} state={state} /> : tab === 'code' ? <ProjectionCode store={store} state={state} /> : <>
        <TaskNav store={store} state={state}>
        {state.active && <LayersPanel document={state.active} selected={state.selected} select={ids => store.select(ids)} execute={execute} fail={error => store.fail(error)} disabled={state.pending} clipboard={clipboard} setClipboard={setClipboard} actionsOpen={layerActionsOpen} onActionsToggle={setLayerActionsOpen} />}
        </TaskNav>
        {state.active && (state.selected.length ? <Inspector store={store} document={state.active} selected={state.selected} execute={execute} fail={error => store.fail(error)} disabled={state.pending} mode={tab} /> : <ArtboardProperties store={store} state={state} />)}
        {tab === 'properties' && (!!state.selected.length || !!state.active?.interactions.length) && <InteractionsPanel store={store} state={state} />}
      </>}
    </div>
  </aside>;
}
