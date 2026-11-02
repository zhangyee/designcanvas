import { useRef, useState } from 'react';
import type { PointerEventHandler, ReactNode } from 'react';
import { InlineLabel } from './InlineLabel.js';
import { Icon } from './Icons.js';
import { useDismiss } from './useDismiss.js';
export function ArtboardFrame({ id, name, x, y, width, height, selected, pending, dragging, resetting, offset = 0, onSelect, onFocus, onPreview, onRename, currentName, onExport, onMoveStart, onMove, onMoveEnd, onMoveCancel, children }: {
  id: string; name: string; x: number; y: number; width: number; height: number; selected: boolean; pending: boolean; dragging: boolean; resetting: boolean; offset?: number;
  onSelect: () => void; onFocus: () => void; onPreview?: ((mode: 'canvas' | 'fullscreen') => void) | undefined;
  onRename: (name: string) => Promise<unknown>; currentName: () => string; onExport?: (() => void) | undefined;
  onMoveStart: PointerEventHandler<HTMLElement>; onMove: PointerEventHandler<HTMLElement>; onMoveEnd: PointerEventHandler<HTMLElement>; onMoveCancel: PointerEventHandler<HTMLElement>; children: ReactNode;
}) {
  const [menu, setMenu] = useState(false);
  const panel = useRef<HTMLDivElement>(null); const invoker = useRef<HTMLButtonElement | null>(null);
  const close = () => setMenu(false); useDismiss(!!menu, panel, invoker, close);
  const open = (target: HTMLButtonElement) => { invoker.current = target; setMenu(!menu); };
  return <article data-dc-artboard={id} data-dc-slot={id} className={`canvas-artboard${selected ? ' dc-selected' : ''}${dragging ? ' dc-dragging' : ''}`} style={{ position: 'absolute', left: x, top: y, width, height, transition: resetting ? 'none' : undefined, transform: offset ? `translateX(${offset}px)` : undefined }} onClick={onSelect}>
    <div className="dc-header" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
      <div className="dc-labelrow"><button className="dc-grip" aria-label={`Move artboard ${name}`} title="Drag to reorder" disabled={pending && !dragging} onPointerDown={onMoveStart} onPointerMove={onMove} onPointerUp={onMoveEnd} onPointerCancel={onMoveCancel} onLostPointerCapture={onMoveCancel}><Icon name="grip" /></button><div className="dc-labeltext" onClick={onFocus} title="Click to focus"><InlineLabel name={name} label={`Artboard title ${name}`} pending={pending} currentName={currentName} onCommit={onRename} /></div></div>
      <div className="dc-btns">
        {!onPreview && <button disabled={pending} className="dc-expand" aria-label={`Focus ${name}`} title="Focus" onClick={onFocus}><Icon name="expand" /></button>}
        {onExport && <button disabled={pending} className="dc-export" aria-label={`Export ${name}`} title="Export" onClick={onExport}><Icon name="export" /></button>}
        {onPreview && <button disabled={pending} className="dc-play-button" aria-label={`Play ${name}`} aria-expanded={menu} onClick={event => open(event.currentTarget)}><Icon name="play" />PLAY</button>}
        {menu && onPreview && <div ref={panel} className="dc-menu" role="menu" aria-label={`${name} play`}>
          <button disabled={pending} onClick={() => { close(); invoker.current?.focus(); onPreview('canvas'); }}>Play on canvas</button><button disabled={pending} onClick={() => { close(); invoker.current?.focus(); onPreview('fullscreen'); }}>Play full screen</button>
        </div>}
      </div>
    </div>
    <div className="dc-card" style={{ width, height }}>{children}</div>
    {selected && <div className="dc-selection" aria-hidden="true">{['nw', 'ne', 'sw', 'se'].map(corner => <i key={corner} className={corner} />)}</div>}
  </article>;
}
