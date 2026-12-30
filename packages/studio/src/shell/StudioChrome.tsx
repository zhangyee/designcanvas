import type { CanvasPresentation } from '../panels/ExportPanel.js';
import { artboardCreationReason, toolKeys, type CanvasTool } from '../canvas/canvas-tools.js';
import { useEffect, useRef, useState } from 'react';
import type { StudioStore, StudioState } from '../state/studio-store.js';
import { useDismiss } from '../canvas/useDismiss.js';
import { TaskName } from '../canvas/InlineLabel.js';
import { Icon } from '../canvas/Icons.js';
import { ExportPanel } from '../panels/ExportPanel.js';
import { VariantsPanel } from '../panels/VariantsPanel.js';
import { SnapshotsPanel, VersionHistory } from '../panels/SnapshotsPanel.js';
export function StudioChrome({ store, state, onProperties, onReviewBrief, dockOpen, tool, onTool, exportRequest, commentMode, onComments, canvasPresentation }: {
  canvasPresentation?: CanvasPresentation | undefined;
  commentMode: boolean; onComments: () => void; onReviewBrief: () => void;
  tool: CanvasTool; onTool: (tool: CanvasTool) => void; exportRequest: number; store: StudioStore; state: StudioState; onProperties: () => void; dockOpen: boolean;
}) {
  const [menu, setMenu] = useState<'task' | 'versions' | 'export'>();
  const invoker = useRef<HTMLElement | null>(null); const panel = useRef<HTMLDivElement>(null);
  const close = () => { setMenu(undefined); invoker.current?.focus(); };
  const open = (next: typeof menu, target: HTMLElement) => { invoker.current = target; setMenu(previous => previous === next ? undefined : next); };
  useDismiss(!!menu, panel, invoker, () => setMenu(undefined));
  useEffect(() => { if (menu) [...panel.current?.querySelectorAll<HTMLElement>('button,input,select') ?? []].find(element => element.getClientRects().length && !element.matches(':disabled'))?.focus(); }, [menu]);
  useEffect(() => { if (exportRequest) { invoker.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; setMenu('export'); } }, [exportRequest]);
  const blocked = state.pending || state.textDraftDirty || !!state.manifest?.readOnly;
  const version = state.manifest?.designVersion;
  return <div className="studio-chrome">
    <div className="studio-title-capsule">
      <button className="studio-task-title" aria-label="Task menu" aria-expanded={menu === 'task'} title={state.manifest?.name} onClick={event => open('task', event.currentTarget)}><strong>{state.manifest?.name ?? 'Loading session…'}</strong><Icon name="down" /></button>
      {version && <button className="studio-design-version" type="button"
        aria-label={`Design version ${version.label}`} aria-haspopup="dialog" aria-expanded={menu === 'versions'}
        title={version.label} onClick={event => open('versions', event.currentTarget)}>
        <span>{version.label}</span>
      </button>}
      <span className="chrome-divider" />
      <button aria-label="Undo" title="Undo (⌘/Ctrl Z)" aria-keyshortcuts="Meta+Z Control+Z" disabled={!state.canUndo || blocked} onClick={() => { void store.undo(); }}><Icon name="undo" /></button>
      <button aria-label="Redo" title="Redo (⌘/Ctrl Shift Z)" aria-keyshortcuts="Meta+Shift+Z Control+Shift+Z" disabled={!state.canRedo || blocked} onClick={() => { void store.redo(); }}><Icon name="redo" /></button>
      {(['select', 'hand', 'text', 'artboard', 'note', 'comment'] as const).map(value => {
        if (value === 'comment' && (!state.manifest || state.manifest.readOnly)) return null;
        const label = value === 'comment' ? 'Comments' : value[0]!.toUpperCase() + value.slice(1);
        const creation = value === 'text' || value === 'artboard' || value === 'note';
        const reason = value === 'artboard' && artboardCreationReason(state);
        return <button key={value} aria-label={creation ? label + ' tool' : label}
          title={reason || label + ' (' + toolKeys[value] + ')'} aria-keyshortcuts={toolKeys[value]}
          disabled={creation && (blocked || !state.manifest)}
          aria-pressed={value === 'comment' ? commentMode : !commentMode && tool === value}
          onClick={() => value === 'comment' ? onComments() : onTool(value)}><Icon name={value} /></button>;
      })}
    </div>
    <div hidden={!menu} ref={panel} className={`studio-popover studio-popover-${menu}`} role="dialog" aria-label={menu === 'task' ? 'Task actions' : menu === 'export' ? 'Export design' : 'Design versions'}>
      {menu === 'task' && <>
        <div className="popover-heading"><TaskName name={state.manifest?.name ?? ''} store={store} pending={blocked} label="Task name" /></div>
        <button aria-label={dockOpen ? 'Artboards and layers' : 'Properties'} onClick={() => { setMenu(undefined); onProperties(); }}>Artboards and layers</button>
        {state.brief && <button onClick={() => { close(); onReviewBrief(); }}>Review brief</button>}
        <button aria-label="Versions" onClick={() => setMenu('versions')}>Versions <span>Variants & snapshots</span></button>
        <button aria-label="Export" onClick={() => setMenu('export')}>Export design</button>
      </>}
      {menu === 'versions' && <>
        <div className="popover-heading">Versions<button aria-label="Close versions" onClick={close}><Icon name="close" /></button></div>
        <VersionHistory store={store} state={state} />
        <VariantsPanel store={store} state={state} />
        <SnapshotsPanel store={store} state={state} />
      </>}
      <div hidden={menu !== 'export'}><div className="popover-heading">Export design<button aria-label="Close export" onClick={close}><Icon name="close" /></button></div><ExportPanel canvasPresentation={canvasPresentation} store={store} state={state} currentArtboardRequest={exportRequest} /></div>
    </div>
  </div>;
}
