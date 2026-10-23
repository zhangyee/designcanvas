import { useEffect, useRef, useState } from 'react';
import type { StudioState } from '../state/studio-store.js';
import { StatusBar } from '../panels/StatusBar.js';
import { Icon } from './Icons.js';
import { useDismiss } from './useDismiss.js';
export type CanvasTheme = 'dark' | 'light' | 'warm';
export function CanvasToolbar({ zoom, onZoom, onFit, theme, onTheme, state, dockOpen, selected, onProperties, onPreview }: { selected?: boolean; dockOpen?: boolean; onProperties?: (() => void) | undefined; onPreview?: ((id: string, mode: 'canvas' | 'fullscreen') => void) | undefined; zoom: number; onZoom: (zoom: number) => void; onFit: (all: boolean) => void; state: StudioState; theme: CanvasTheme; onTheme: (theme: CanvasTheme) => void }) {
  const [play, setPlay] = useState(false); const playPanel = useRef<HTMLDivElement>(null); const playInvoker = useRef<HTMLButtonElement>(null);
  useDismiss(play, playPanel, playInvoker, () => setPlay(false));
  const [open, setOpen] = useState(false); const panel = useRef<HTMLDivElement>(null); const invoker = useRef<HTMLButtonElement>(null);
  useDismiss(open, panel, invoker, () => setOpen(false));
  const [draft, setDraft] = useState(String(Math.round(zoom * 100)));
  useEffect(() => setDraft(String(Math.round(zoom * 100))), [zoom]);
  const apply = () => { const value = Number(draft); if (Number.isFinite(value) && value > 0) { const bounded = Math.max(10, Math.min(800, value)); setDraft(String(bounded)); onZoom(bounded / 100); } else setDraft(String(Math.round(zoom * 100))); };
  return <div className="canvas-tools" aria-label="Canvas view controls">
    <StatusBar state={state} />
    {(dockOpen || selected) && <><button ref={playInvoker} aria-label="Preview prototype" title="Play" disabled={!state.active || state.pending} aria-expanded={play} onClick={() => { setOpen(false); setPlay(!play); }}><Icon name="play" /></button><button aria-label="Properties" title="Properties" aria-expanded={dockOpen} onClick={onProperties}><Icon name="properties" /></button></>}
    {play && <div ref={playPanel} className="canvas-view-menu canvas-play-menu" role="dialog" aria-label="Play options">{(['canvas', 'fullscreen'] as const).map(mode => <button key={mode} disabled={state.pending || !state.active} onClick={() => { if (state.active) onPreview?.(state.active.id, mode); setPlay(false); }}>{mode === 'canvas' ? 'Play on canvas' : 'Play full screen'}</button>)}</div>}
    <button ref={invoker} className="canvas-zoom-trigger" aria-label={`Zoom: ${Math.round(zoom * 100)}%`} aria-expanded={open} onClick={() => { setPlay(false); setOpen(!open); }}><span>{Math.round(zoom * 100)}%</span><Icon name="down" /></button>
    {open && <div ref={panel} className="canvas-view-menu" role="dialog" aria-label="View options">
    <div className="canvas-zoom"><input aria-label="Canvas zoom percent" type="number" min="10" max="800" value={draft} onChange={event => setDraft(event.target.value)} onBlur={apply} onKeyDown={event => { if (event.key === 'Enter') { apply(); event.currentTarget.blur(); } }} /><span>%</span></div>
    <button aria-label="Zoom out" onClick={() => onZoom(zoom / 1.2)}><Icon name="minus" />Zoom out</button>
    <button aria-label="Zoom in" onClick={() => onZoom(zoom * 1.2)}><Icon name="plus" />Zoom in</button>
    <div role="radiogroup" aria-label="Zoom preset">{[.25, .5, .75, 1, 1.5, 2].map(value => <button key={value} role="radio" aria-checked={Math.abs(zoom - value) < .0001} onClick={() => onZoom(value)}>{value * 100}%</button>)}</div>
    <button onClick={() => onFit(false)} title="Fit active artboard">Fit</button><button onClick={() => onFit(true)}>Fit all</button>
    <select aria-label="Canvas theme" value={theme} onChange={event => onTheme(event.target.value as CanvasTheme)}><option value="dark">Dark</option><option value="light">Light</option><option value="warm">Warm</option></select>
    </div>}
  </div>;
}
