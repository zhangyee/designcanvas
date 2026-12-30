import { useEffect, useState } from 'react';
import type { Drawing, StudioStore } from '../state/studio-store.js';
import { Icon } from './Icons.js';

function progress({ saving, parts, expectedCount, mode }: Drawing) {
  const action = mode === 'edit' ? 'Editing' : mode === 'redesign' ? 'Redrawing' : 'Drawing';
  const label = saving ? 'Saving' : parts.length ? action : 'Preparing';
  const count = parts.length ? String(parts.length) + (expectedCount ? ' / ' + expectedCount : '') : '';
  return { label, count };
}

export function DrawingControls({ drawing, store, reveal }: { drawing: Drawing; store: StudioStore; reveal: () => void }) {
  const { drawingId, saving } = drawing;
  const [stopping, setStopping] = useState(false);
  const [failed, setFailed] = useState(false);
  const stop = async () => {
    setStopping(true);
    try {
      const result = await store.client.cancelDrawing(drawingId);
      if (result.cancelled) store.releaseDrawing(drawingId);
    } catch { setFailed(true); }
    finally { setStopping(false); }
  };
  const { label, count } = progress(drawing);
  const status = saving ? label : stopping ? 'Stopping' : failed ? 'Retry stop' : label;
  return <div className="drawing-controls">
    <button type="button" aria-label="Fit drawing to view" title="Fit drawing to view" onClick={reveal}>
      <i aria-hidden="true" />
      <span role="status" className="drawing-status">{status}{count && <> <b>{count}</b></>}</span>
    </button>
    {!saving && <button className="drawing-stop" type="button" onClick={() => void stop()} disabled={stopping} title="Stop and discard drawing" aria-label="Stop and discard drawing">
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><rect x="3" y="3" width="8" height="8" rx="2" fill="currentColor" /></svg>
    </button>}
  </div>;
}

export function DrawingLocator({ drawing, name, reveal }: { drawing: Drawing; name: string; reveal: () => void }) {
  const [outside, setOutside] = useState(false);
  useEffect(() => {
    const status = document.querySelector<HTMLElement>(`[data-dc-artboard="${drawing.artboardId}"] .drawing-status`);
    if (!status) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setOutside(!entry.intersectionRect.width || entry.intersectionRatio < .98);
    }, { threshold: [0, .98, 1] });
    observer.observe(status);
    return () => observer.disconnect();
  }, [drawing.artboardId]);
  if (!outside) return null;
  const { label, count } = progress(drawing);
  return <button type="button" className="drawing-locator" onClick={reveal} title={name}><Icon name="expand" />Show drawing<span>{name}</span>{label} {count}</button>;
}
