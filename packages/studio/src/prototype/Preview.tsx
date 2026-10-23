import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { StudioState, StudioStore } from '../state/studio-store.js';
import { navigationTarget } from './interactions.js';
import { recordProjectionFrame } from '../annotations/rendered-frame.js';
export function Preview({ store, state, start, close, mode = 'canvas' }: { store: StudioStore; state: StudioState; start: string; close: () => void; mode?: 'canvas' | 'fullscreen' }) {
  const [history, setHistory] = useState([start]); const [error, setError] = useState('');
  const root = useRef<HTMLElement>(null);
  const frame = useRef<HTMLIFrameElement>(null); const cleanup = useRef<(() => void) | undefined>(undefined);
  const active = state.artboards[history.at(-1)!];
  useEffect(() => () => cleanup.current?.(), []);
  // Both modes are a read-only preview session. The retained editor and dock
  // are inert; Tab traverses toolbar and owned projection controls as one cycle.
  const key = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); return; }
    if (event.key !== 'Tab') return;
    const focusable = (scope: ParentNode | null | undefined) => [...scope?.querySelectorAll<HTMLElement>('button,input,select,textarea,a[href],[tabindex]') ?? []].filter(element => element.tabIndex >= 0 && !element.matches(':disabled') && element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden');
    const controls = focusable(root.current); const projected = focusable(frame.current?.contentDocument);
    const targets: HTMLElement[] = [...controls, ...projected];
    if (!projected.length && frame.current) targets.push(frame.current);
    const focused = document.activeElement === frame.current && projected.length ? frame.current?.contentDocument?.activeElement : document.activeElement;
    const index = targets.findIndex(element => element === focused);
    const next = index < 0 ? 0 : (index + (event.shiftKey ? -1 : 1) + targets.length) % targets.length;
    event.preventDefault(); event.stopImmediatePropagation(); (targets[next] ?? root.current)?.focus();
  };
  const liveKey = useRef(key); liveKey.current = key;
  useLayoutEffect(() => { root.current?.querySelector<HTMLElement>('button:not(:disabled)')?.focus(); }, []);
  useEffect(() => { const handle = (event: KeyboardEvent) => liveKey.current(event); document.addEventListener('keydown', handle); return () => document.removeEventListener('keydown', handle); }, []);
  const connect = () => {
    cleanup.current?.(); const doc = frame.current?.contentDocument; if (!doc || !active) return;
    recordProjectionFrame(frame.current!, active);
    const click = (event: MouseEvent) => {
      event.preventDefault(); event.stopPropagation();
      const target = navigationTarget(active, event.target instanceof doc.defaultView!.Element ? event.target as Element : null);
      if (!target) return;
      if (!state.artboards[target]) { setError('Target artboard no longer exists. Re-read the current design.'); return; }
      setError(''); setHistory(previous => [...previous, target]);
    };
    const prevent = (event: Event) => event.preventDefault();
    const staticControl = (event: Event) => { if (event instanceof doc.defaultView!.KeyboardEvent && (event.key === 'Escape' || event.key === 'Tab')) { liveKey.current(event as KeyboardEvent); return; } if ((event.target as Element | null)?.closest('input,textarea,select') && (!(event instanceof doc.defaultView!.KeyboardEvent) || event.key !== 'Tab')) event.preventDefault(); };
    doc.addEventListener('click', click, true); doc.addEventListener('submit', prevent, true); doc.addEventListener('auxclick', prevent, true); doc.addEventListener('beforeinput', prevent, true); doc.addEventListener('keydown', staticControl, true); doc.addEventListener('pointerdown', staticControl, true);
    cleanup.current = () => { doc.removeEventListener('click', click, true); doc.removeEventListener('submit', prevent, true); doc.removeEventListener('auxclick', prevent, true); doc.removeEventListener('beforeinput', prevent, true); doc.removeEventListener('keydown', staticControl, true); doc.removeEventListener('pointerdown', staticControl, true); };
  };
  return <section ref={root} tabIndex={-1} role="dialog" aria-modal="true" className="prototype-preview" aria-label="Prototype preview" data-mode={mode}><div className="toolbar"><button disabled={history.length < 2} onClick={() => { setError(''); setHistory(previous => previous.slice(0, -1)); }}>Back</button><button onClick={() => { setError(''); setHistory([start]); }}>Restart</button><button onClick={close}>Close preview</button></div>{error && <p role="alert">{error}</p>}{active ? <iframe key={`${active.id}:${active.artboardRevision}`} ref={frame} title={`Prototype: ${active.name}`} data-dc-artboard={active.id} src={`${store.client.projectionUrl(active.id)}?revision=${active.artboardRevision}`} sandbox="allow-same-origin" onLoad={connect} style={{ width: active.width, height: active.height, border: 0 }} /> : <p role="alert">Target artboard no longer exists. Close preview and re-read the current design.</p>}</section>;
}
