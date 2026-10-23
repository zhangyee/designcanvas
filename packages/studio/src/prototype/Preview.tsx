import { useEffect, useRef, useState } from 'react';
import type { StudioState, StudioStore } from '../state/studio-store.js';
import { navigationTarget } from './interactions.js';
import { recordProjectionFrame } from '../annotations/rendered-frame.js';
export function Preview({ store, state, start, close, mode = 'canvas' }: { store: StudioStore; state: StudioState; start: string; close: () => void; mode?: 'canvas' | 'fullscreen' }) {
  const [history, setHistory] = useState([start]); const [error, setError] = useState('');
  const frame = useRef<HTMLIFrameElement>(null); const cleanup = useRef<(() => void) | undefined>(undefined);
  const active = state.artboards[history.at(-1)!];
  useEffect(() => () => cleanup.current?.(), []);
  useEffect(() => { const key = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); } }; window.addEventListener('keydown', key, true); return () => window.removeEventListener('keydown', key, true); }, [close]);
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
    const staticControl = (event: Event) => { if (event instanceof doc.defaultView!.KeyboardEvent && event.key === 'Escape') { event.preventDefault(); close(); return; } if ((event.target as Element | null)?.closest('input,textarea,select') && (!(event instanceof doc.defaultView!.KeyboardEvent) || event.key !== 'Tab')) event.preventDefault(); };
    doc.addEventListener('click', click, true); doc.addEventListener('submit', prevent, true); doc.addEventListener('auxclick', prevent, true); doc.addEventListener('beforeinput', prevent, true); doc.addEventListener('keydown', staticControl, true); doc.addEventListener('pointerdown', staticControl, true);
    cleanup.current = () => { doc.removeEventListener('click', click, true); doc.removeEventListener('submit', prevent, true); doc.removeEventListener('auxclick', prevent, true); doc.removeEventListener('beforeinput', prevent, true); doc.removeEventListener('keydown', staticControl, true); doc.removeEventListener('pointerdown', staticControl, true); };
  };
  return <section className="prototype-preview" aria-label="Prototype preview" data-mode={mode}><div className="toolbar"><button disabled={history.length < 2} onClick={() => { setError(''); setHistory(previous => previous.slice(0, -1)); }}>Back</button><button onClick={() => { setError(''); setHistory([start]); }}>Restart</button><button onClick={close}>Close preview</button></div>{error && <p role="alert">{error}</p>}{active ? <iframe key={`${active.id}:${active.artboardRevision}`} ref={frame} title={`Prototype: ${active.name}`} data-dc-artboard={active.id} src={`${store.client.projectionUrl(active.id)}?revision=${active.artboardRevision}`} sandbox="allow-same-origin" onLoad={connect} style={{ width: active.width, height: active.height, border: 0 }} /> : <p role="alert">Target artboard no longer exists. Close preview and re-read the current design.</p>}</section>;
}
