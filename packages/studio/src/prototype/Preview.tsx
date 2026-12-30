import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { StudioState, StudioStore } from '../state/studio-store.js';
import { ArtboardPicker } from './ArtboardPicker.js';
import { Icon } from '../canvas/Icons.js';
import { usePreviewZoom } from './usePreviewZoom.js';
import './preview.css';
import { navigationTarget } from './interactions.js';
import { recordProjectionFrame, renderedFrame } from '../annotations/rendered-frame.js';

export function Preview({ store, state, start, close }: { store: StudioStore; state: StudioState; start: string; close: () => void }) {
  const [history, setHistory] = useState([start]); const [error, setError] = useState('');
  const root = useRef<HTMLElement>(null);
  const frame = useRef<HTMLIFrameElement>(null); const cleanup = useRef<(() => void) | undefined>(undefined);
  const activeId = history.at(-1)!;
  const active = state.artboards[activeId];
  const sections = state.manifest?.variants.filter(variant => variant.artboards.length) ?? [];
  const boards = sections.flatMap(variant => variant.artboards.map(board => ({
    id: board.id, name: board.name, variant: variant.name,
  })));
  const initial = boards.find(board => board.id === start) ?? boards[0];
  useLayoutEffect(() => {
    if (state.pending || !state.manifest || state.refreshFailed) return;
    if (!initial) { close(); return; }
    const available = new Set(boards.map(board => board.id));
    setHistory(previous => {
      const kept = previous.filter(id => available.has(id));
      return kept.length === previous.length ? previous : kept.length ? kept : [initial.id];
    });
  }, [state.manifest, state.pending, state.refreshFailed, start, close]);
  const position = boards.findIndex(board => board.id === activeId);
  const navigate = (id: string) => {
    if (!store.snapshot().artboards[id]) { setError('Target artboard no longer exists. Re-read the current design.'); return; }
    setError('');
    setHistory(previous => previous.at(-1) === id ? previous : [...previous, id]);
  };
  const step = (delta: number) => {
    if (!boards.length) return;
    const origin = position < 0 && delta < 0 ? 0 : position;
    const next = boards[(origin + delta + boards.length) % boards.length];
    if (next) navigate(next.id);
  };
  const { viewport, zoom, fitting, reset, scale, attachZoom, minZoom, maxZoom } = usePreviewZoom(active?.width ?? 1, active?.height ?? 1, active?.id);
  const actualSize = () => scale(1 / zoom);
  const revision = state.projectionVersions[activeId] ?? active?.artboardRevision;
  const version = `${activeId}:${active?.artboardRevision}:${active?.taskRevision}:${revision}`;
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  const available = !state.pending && !state.refreshFailed;
  useLayoutEffect(() => {
    setStatus('loading');
    return () => { cleanup.current?.(); cleanup.current = undefined; };
  }, [version, available]);
  const key = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); return; }
    const plain = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;
    if (plain && sections.length > 1 && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      const current = sections.findIndex(section => section.artboards.some(board => board.id === activeId));
      const delta = event.key === 'ArrowUp' ? -1 : 1;
      const next = sections[(current + delta + sections.length) % sections.length]?.artboards[0];
      if (next) navigate(next.id);
      return;
    }
    if (plain && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      event.stopImmediatePropagation();
      step(event.key === 'ArrowLeft' ? -1 : 1);
      return;
    }
    if (!event.altKey && ['+', '=', '-', '0', '1'].includes(event.key)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === '0') reset();
      else if (event.key === '1') actualSize();
      else scale(event.key === '-' ? .8 : 1.25);
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = (scope: ParentNode | null | undefined) => [...scope?.querySelectorAll<HTMLElement>('button,input,select,textarea,a[href],[tabindex]') ?? []].filter(element => element.tabIndex >= 0 && !element.matches(':disabled') && element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden');
    const controls = focusable(root.current); const projected = focusable(frame.current?.contentDocument);
    const targets: HTMLElement[] = [...controls, ...projected];
    if (!projected.length && frame.current && status === 'ready') targets.push(frame.current);
    const focused = document.activeElement === frame.current && projected.length ? frame.current?.contentDocument?.activeElement : document.activeElement;
    const index = targets.findIndex(element => element === focused);
    const next = index < 0 ? 0 : (index + (event.shiftKey ? -1 : 1) + targets.length) % targets.length;
    event.preventDefault(); event.stopImmediatePropagation(); (targets[next] ?? root.current)?.focus();
  };
  const liveKey = useRef(key); liveKey.current = key;
  useLayoutEffect(() => { root.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus(); }, []);
  useEffect(() => { const handle = (event: KeyboardEvent) => liveKey.current(event); document.addEventListener('keydown', handle); return () => document.removeEventListener('keydown', handle); }, []);
  const connect = () => {
    cleanup.current?.();
    const element = frame.current;
    const doc = element?.contentDocument;
    if (!element || !doc || !active) { setStatus('failed'); return; }
    recordProjectionFrame(element, active);
    if (!renderedFrame(element, active)) { setStatus('failed'); return; }
    setStatus('ready');
    const click = (event: MouseEvent) => {
      event.preventDefault(); event.stopPropagation();
      const target = navigationTarget(active, event.target instanceof doc.defaultView!.Element ? event.target as Element : null);
      if (target) navigate(target);
    };
    const prevent = (event: Event) => event.preventDefault();
    const staticControl = (event: Event) => {
      if (event instanceof doc.defaultView!.KeyboardEvent) liveKey.current(event as KeyboardEvent);
      if ((event.target as Element | null)?.closest('input,textarea,select')) event.preventDefault();
    };
    const detachZoom = attachZoom(doc, element);
    doc.addEventListener('click', click, true); doc.addEventListener('submit', prevent, true); doc.addEventListener('auxclick', prevent, true); doc.addEventListener('beforeinput', prevent, true); doc.addEventListener('keydown', staticControl, true); doc.addEventListener('pointerdown', staticControl, true);
    cleanup.current = () => { detachZoom(); doc.removeEventListener('click', click, true); doc.removeEventListener('submit', prevent, true); doc.removeEventListener('auxclick', prevent, true); doc.removeEventListener('beforeinput', prevent, true); doc.removeEventListener('keydown', staticControl, true); doc.removeEventListener('pointerdown', staticControl, true); };
  };
  return <section ref={root} tabIndex={-1} role="dialog" aria-modal="true" className="prototype-preview" aria-label="Prototype preview" data-mode="fullscreen">
    <div className="toolbar preview-controls" role="group" aria-label="Preview controls">
      <button aria-label="Back" title="Back" disabled={history.length < 2} onClick={() => { setError(''); setHistory(previous => previous.slice(0, -1)); }}><Icon name="back" /></button>
      <button aria-label="Restart" title="Restart" onClick={() => { setError(''); if (initial) setHistory([initial.id]); reset(); }}><Icon name="restart" /></button>
      <span className="chrome-divider" />
      <ArtboardPicker boards={boards} position={position} navigate={navigate} step={step} />
      <span className="chrome-divider" />
      <button aria-label="Zoom out" title="Zoom out (−)" aria-keyshortcuts="-" disabled={zoom <= minZoom} onClick={() => scale(.8)}><Icon name="minus" /></button>
      <button className="preview-percent" aria-label="Actual size" title="Actual size (1)" aria-keyshortcuts="1" onClick={actualSize}>{Math.max(1, Math.round(zoom * 100))}%</button>
      <button aria-label="Zoom in" title="Zoom in (+)" aria-keyshortcuts="Plus" disabled={zoom >= maxZoom} onClick={() => scale(1.25)}><Icon name="plus" /></button>
      <button aria-label="Fit to window" title="Fit to window (0)" aria-keyshortcuts="0" aria-pressed={fitting} onClick={reset}><Icon name="fit" /></button>
      <span className="chrome-divider" />
      <button aria-label="Close preview" title="Close preview (Esc)" aria-keyshortcuts="Escape" onClick={close}><Icon name="close" /></button>
    </div>
    {error && <p role="alert">{error}</p>}
    <div className="preview-viewport" ref={viewport}>
      {active && <div className="preview-sheet" style={{ width: active.width * zoom, height: active.height * zoom, visibility: available && status === 'ready' ? 'visible' : 'hidden' }}>
        {available && <iframe key={version} ref={frame} title={`Prototype: ${active.name}`} data-dc-artboard={active.id}
          src={`${store.client.projectionUrl(active.id)}?revision=${revision}`} sandbox="allow-same-origin" onLoad={connect} onError={() => setStatus('failed')}
          style={{ width: active.width, height: active.height, transform: `scale(${zoom})` }} />}
      </div>}
      {state.refreshFailed || status === 'failed'
        ? <p className="preview-message" role="alert">Preview unavailable. Waiting for the current design.</p>
        : status === 'loading' && <p className="preview-message" role="status">Loading preview…</p>}
    </div>
  </section>;
}
