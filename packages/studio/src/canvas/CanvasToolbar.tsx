import { useEffect, useState } from 'react';
export type CanvasTheme = 'dark' | 'light' | 'warm';
export function CanvasToolbar({ zoom, onZoom, onFit, theme, onTheme }: { zoom: number; onZoom: (zoom: number) => void; onFit: (all: boolean) => void; theme: CanvasTheme; onTheme: (theme: CanvasTheme) => void }) {
  const [draft, setDraft] = useState(String(Math.round(zoom * 100)));
  useEffect(() => setDraft(String(Math.round(zoom * 100))), [zoom]);
  const apply = () => { const value = Number(draft); if (Number.isFinite(value) && value > 0) { const bounded = Math.max(10, Math.min(800, value)); setDraft(String(bounded)); onZoom(bounded / 100); } else setDraft(String(Math.round(zoom * 100))); };
  return <div className="canvas-tools" aria-label="Canvas view controls">
    <button aria-label="Zoom out" onClick={() => onZoom(zoom / 1.2)}>−</button>
    <div className="canvas-zoom"><input aria-label="Canvas zoom percent" type="number" min="10" max="800" value={draft} onChange={event => setDraft(event.target.value)} onBlur={apply} onKeyDown={event => { if (event.key === 'Enter') { apply(); event.currentTarget.blur(); } }} /><span>%</span></div>
    <button aria-label="Zoom in" onClick={() => onZoom(zoom * 1.2)}>+</button>
    <select aria-label="Zoom preset" value="" onChange={event => { if (event.target.value) onZoom(Number(event.target.value)); }}><option value="" disabled>Zoom</option>{[.34, .5, .9, 1, 2].map(value => <option key={value} value={value}>{value * 100}%</option>)}</select>
    <button onClick={() => onFit(false)} title="Fit active artboard">Fit</button><button onClick={() => onFit(true)}>Fit all</button>
    <select aria-label="Canvas theme" value={theme} onChange={event => onTheme(event.target.value as CanvasTheme)}><option value="dark">Dark</option><option value="light">Light</option><option value="warm">Warm</option></select>
  </div>;
}
