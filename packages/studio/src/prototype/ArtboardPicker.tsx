import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Icon } from '../canvas/Icons.js';

interface PickerProps {
  boards: { id: string; name: string; variant: string }[];
  position: number;
  navigate: (id: string) => void;
  step: (delta: number) => void;
}

export function ArtboardPicker({ boards, position, navigate, step }: PickerProps) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const current = boards[position];
  const disabled = !boards.length || (boards.length === 1 && !!current);
  const showVariants = boards.some(board => board.variant !== boards[0]?.variant);
  const dismiss = () => { setOpen(false); trigger.current?.focus(); };
  useLayoutEffect(() => {
    if (!open) return;
    const list = menu.current;
    const item = list?.querySelector<HTMLElement>('[aria-checked=true]') ?? list?.querySelector('button');
    item?.focus();
  }, [open, position]);

  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Tab' || event.key === 'ArrowLeft' || event.key === 'ArrowRight') { dismiss(); return; }
    event.stopPropagation();
    if (event.key === 'Escape') { event.preventDefault(); dismiss(); return; }
    const items = [...event.currentTarget.querySelectorAll('button')];
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const destination = {
      ArrowDown: (index + 1) % items.length,
      ArrowUp: (index - 1 + items.length) % items.length,
      Home: 0, End: items.length - 1,
    }[event.key];
    if (destination !== undefined) { event.preventDefault(); items[destination]?.focus(); }
  };

  return <>
    <button aria-label="Previous artboard" title="Previous artboard (←)" aria-keyshortcuts="ArrowLeft"
      disabled={disabled} onClick={() => step(-1)}><Icon name="previous" /></button>
    <div className="preview-picker" onBlur={event => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}>
      <button ref={trigger} className="preview-current" aria-label="Switch artboard" aria-haspopup="menu" aria-live="polite" aria-atomic="true"
        aria-expanded={open} aria-controls={open ? menuId : undefined} title={current && `${current.variant} · ${current.name}`}
        disabled={disabled} onClick={() => setOpen(value => !value)}
        onKeyDown={event => { if (event.key === 'ArrowDown') { event.preventDefault(); setOpen(true); } }}>
        <span className="preview-board-name">{current?.name ?? 'Artboards'}</span>
        <span className="preview-index">{position + 1} / {boards.length}</span>
        {!disabled && <Icon name="down" />}
      </button>
      {open && <div ref={menu} id={menuId} className="preview-list" role="menu" aria-label="Artboards" onKeyDown={key}>
        {boards.map((board, index) => <button key={board.id} role="menuitemradio" tabIndex={-1}
          aria-checked={position === index} onClick={() => { dismiss(); navigate(board.id); }}>
          <span className="preview-index" aria-hidden="true">{index + 1}</span>
          <span>{showVariants && <small>{board.variant}</small>}{board.name}</span>
          {position === index && <Icon name="check" />}
        </button>)}
      </div>}
    </div>
    <button aria-label="Next artboard" title="Next artboard (→)" aria-keyshortcuts="ArrowRight"
      disabled={disabled} onClick={() => step(1)}><Icon name="next" /></button>
  </>;
}
