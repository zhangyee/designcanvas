import type { PointerEventHandler, ReactNode } from 'react';
import { InlineLabel } from './InlineLabel.js';
import { Icon } from './Icons.js';
export function ArtboardFrame({ drawingControls, completed, id, name, x, y, width, height, selected, pending, dragging, resetting, offsetX = 0, offsetY = 0, onSelect, onPreview, onRename, currentName, onExport, onMoveStart, onMove, onMoveEnd, onMoveCancel, children }: {
  drawingControls?: ReactNode; completed?: boolean; id: string; name: string; x: number; y: number; width: number; height: number; selected: boolean; pending: boolean; dragging: boolean; resetting: boolean; offsetX?: number; offsetY?: number;
  onSelect: () => void; onPreview: () => void;
  onRename: (name: string) => Promise<unknown>; currentName: () => string; onExport?: (() => void) | undefined;
  onMoveStart: PointerEventHandler<HTMLElement>; onMove: PointerEventHandler<HTMLElement>; onMoveEnd: PointerEventHandler<HTMLElement>; onMoveCancel: PointerEventHandler<HTMLElement>; children: ReactNode;
}) {
  return <article data-dc-artboard={id} data-dc-slot={id} className={`canvas-artboard${selected ? ' dc-selected' : ''}${dragging ? ' dc-dragging' : ''}`} style={{ position: 'absolute', left: x, top: y, width, height, transition: resetting ? 'none' : undefined, transform: offsetX || offsetY ? `translate(${offsetX}px, ${offsetY}px)` : undefined }} onClick={onSelect}>
    <div className="dc-header" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
      <div className="dc-labelrow"><button className="dc-grip" aria-label={`Move artboard ${name}`} title="Drag to reorder" disabled={pending && !dragging} onPointerDown={onMoveStart} onPointerMove={onMove} onPointerUp={onMoveEnd} onPointerCancel={onMoveCancel} onLostPointerCapture={onMoveCancel}><Icon name="grip" /></button><div className="dc-labeltext" onClick={onPreview} title="Click to focus"><InlineLabel name={name} label={`Artboard title ${name}`} pending={pending} currentName={currentName} onCommit={onRename} /></div></div>
      {completed && <span className="drawing-completed" role="status" title="Drawing completed"><Icon name="check" /><span>Completed</span></span>}
      {drawingControls ?? <div className="dc-btns">
        <button disabled={pending} className="dc-expand" aria-label={`Focus ${name}`} title="Focus" onClick={onPreview}><Icon name="expand" /></button>
        {onExport && <button disabled={pending} className="dc-export" aria-label={`Export ${name}`} title="Export" onClick={onExport}><Icon name="export" /></button>}
      </div>}
    </div>
    <div className="dc-card" style={{ width, height }}>{children}</div>
    {selected && <div className="dc-selection" aria-hidden="true">{['nw', 'ne', 'sw', 'se'].map(corner => <i key={corner} className={corner} />)}</div>}
  </article>;
}
