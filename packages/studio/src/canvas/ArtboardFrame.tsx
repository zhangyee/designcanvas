import { useRef, useState } from 'react';
import type { PointerEventHandler, ReactNode } from 'react';
import { InlineLabel } from './InlineLabel.js';
import { Icon } from './Icons.js';
import { useDismiss } from './useDismiss.js';
export function ArtboardFrame({ id, name, x, y, width, height, selected, focused, hidden, pending, dragging, resetting, offset = 0, onSelect, onFocus, onOpenProperties, onPreview, onRename, currentName, onDelete, onExport, onMoveStart, onMove, onMoveEnd, onMoveCancel, children }: {
  id: string; name: string; x: number; y: number; width: number; height: number; selected: boolean; focused: boolean; hidden: boolean; pending: boolean; dragging: boolean; resetting: boolean; offset?: number;
  onSelect: () => void; onFocus: () => void; onOpenProperties?: (() => void) | undefined; onPreview?: ((mode: 'canvas' | 'fullscreen') => void) | undefined;
  onRename: (name: string) => Promise<unknown>; currentName: () => string; onDelete: () => void; onExport?: (() => void) | undefined;
  onMoveStart: PointerEventHandler<HTMLElement>; onMove: PointerEventHandler<HTMLElement>; onMoveEnd: PointerEventHandler<HTMLElement>; onMoveCancel: PointerEventHandler<HTMLElement>; children: ReactNode;
}) {
  const [menu, setMenu] = useState<'actions' | 'play'>(); const [armed, setArmed] = useState(false);
  const panel = useRef<HTMLDivElement>(null); const invoker = useRef<HTMLButtonElement | null>(null);
  const close = () => { setMenu(undefined); setArmed(false); }; useDismiss(!!menu, panel, invoker, close);
  const open = (next: 'actions' | 'play', target: HTMLButtonElement) => { invoker.current = target; setArmed(false); setMenu(menu === next ? undefined : next); };
  return <article data-dc-artboard={id} data-dc-slot={id} className={`canvas-artboard${selected ? ' dc-selected' : ''}${focused ? ' dc-focused' : ''}${dragging ? ' dc-dragging' : ''}`} style={{ position: 'absolute', left: x, top: y, width, height, transition: resetting ? 'none' : undefined, transform: offset ? `translateX(${offset}px)` : undefined, visibility: hidden ? 'hidden' : undefined }} onClick={onSelect}>
    <div className="dc-header" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
      <div className="dc-labelrow"><button className="dc-grip" aria-label={`Move artboard ${name}`} title="Drag to reorder" disabled={pending && !dragging} onPointerDown={onMoveStart} onPointerMove={onMove} onPointerUp={onMoveEnd} onPointerCancel={onMoveCancel} onLostPointerCapture={onMoveCancel}><Icon name="grip" /></button><div className="dc-labeltext" onClick={onFocus} title="Click to focus"><InlineLabel name={name} label={`Artboard title ${name}`} pending={pending} currentName={currentName} onCommit={onRename} /></div></div>
      <div className="dc-btns">
        {selected && onPreview && <button className="dc-play-button" aria-label={`Play ${name}`} aria-expanded={menu === 'play'} onClick={event => open('play', event.currentTarget)}><Icon name="play" />PLAY</button>}
        <button className="dc-kebab" aria-label={`More ${name}`} aria-expanded={menu === 'actions'} onClick={event => open('actions', event.currentTarget)}><Icon name="more" /></button>
        <button className="dc-expand" aria-label={`Focus ${name}`} title="Focus" onClick={onFocus}><Icon name="expand" /></button>
        {menu && <div ref={panel} className="dc-menu" role="menu" aria-label={`${name} ${menu}`}>
          {menu === 'play' ? <><button onClick={() => { close(); onPreview?.('canvas'); }}>Play on canvas</button><button onClick={() => { close(); onPreview?.('fullscreen'); }}>Play full screen</button></> : <>
            {onOpenProperties && <button aria-label={`Properties ${name}`} onClick={() => { close(); onOpenProperties(); }}>Properties</button>}
            {onExport && <button aria-label={`Export ${name}`} onClick={() => { close(); onExport(); }}>Export</button>}
            <hr /><button disabled={pending} className="dc-danger" aria-label={armed ? 'Click again to delete' : `Delete ${name}`} onClick={() => { if (armed) { close(); onDelete(); } else setArmed(true); }}>{armed ? 'Click again to delete' : 'Delete'}</button>
          </>}
        </div>}
      </div>
    </div>
    <div className="dc-card" style={{ width, height }}>{children}</div>
    {selected && <div className="dc-selection" aria-hidden="true">{['nw', 'ne', 'sw', 'se'].map(corner => <i key={corner} className={corner} />)}</div>}
  </article>;
}
