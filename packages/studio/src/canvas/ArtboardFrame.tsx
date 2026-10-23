import type { PointerEventHandler, ReactNode } from 'react';
export function ArtboardFrame({ id, name, x, y, width, height, selected, focused, hidden, onSelect, onFocus, onOpenProperties, onPreview, onMoveStart, onMove, onMoveEnd, onMoveCancel, children }: {
  id: string; name: string; x: number; y: number; width: number; height: number; selected: boolean; focused: boolean; hidden: boolean;
  onSelect: () => void; onFocus: () => void; onOpenProperties?: (() => void) | undefined; onPreview?: ((mode: 'canvas' | 'fullscreen') => void) | undefined;
  onMoveStart: PointerEventHandler<HTMLElement>; onMove: PointerEventHandler<HTMLElement>; onMoveEnd: PointerEventHandler<HTMLElement>; onMoveCancel: PointerEventHandler<HTMLElement>; children: ReactNode;
}) {
  return <article data-dc-artboard={id} data-dc-slot={id} className={`canvas-artboard${selected ? ' dc-selected' : ''}${focused ? ' dc-focused' : ''}`} style={{ position: 'absolute', left: x, top: y, width, height, visibility: hidden ? 'hidden' : undefined }} onClick={onSelect}>
    <h3 className="dc-header" aria-label={`Move artboard ${name}`} onPointerDown={onMoveStart} onPointerMove={onMove} onPointerUp={onMoveEnd} onPointerCancel={onMoveCancel}>
      <span className="dc-labelrow"><span className="dc-grip" aria-hidden="true">⠿</span><span className="dc-labeltext" title={name}>{name}</span></span>
      <span className="dc-btns" onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
        {onOpenProperties && <button aria-label={`Properties ${name}`} onClick={onOpenProperties}>⚙</button>}
        {onPreview && <details className="dc-play" onKeyDown={event => { if (event.key === 'Escape') { event.currentTarget.open = false; event.stopPropagation(); } }}><summary aria-label={`Play ${name}`}>▷</summary><div className="dc-menu"><button onClick={() => onPreview('canvas')}>Play on canvas</button><button onClick={() => onPreview('fullscreen')}>Play full screen</button></div></details>}
        <button aria-label={`Focus ${name}`} title="Focus" onClick={event => { event.stopPropagation(); onFocus(); }}>⤢</button>
      </span>
    </h3>
    <div className="dc-card" style={{ width, height }}>{children}</div>
    {selected && <div className="dc-selection" aria-hidden="true">{['nw', 'ne', 'sw', 'se'].map(corner => <i key={corner} className={corner} />)}</div>}
  </article>;
}
