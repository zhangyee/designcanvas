import { useState } from 'react';
import type { StudioState } from '../state/studio-store.js';
import { layerWarning } from '../canvas/selection.js';
export function StatusBar({ state }: { state: StudioState }) {
  const [details, setDetails] = useState(false);
  const count = state.active?.nodes.length ?? 0; const warning = layerWarning(count);
  return <div className="studio-status"><button aria-label="Save status details" aria-expanded={details} onClick={() => setDetails(!details)}><span role="status" title={`Save status: ${state.status}`} className={`save-status save-${state.status}`}>{state.status}</span></button>{state.textDraftDirty && <span className="status-detail" aria-live="polite">{state.canvasItemPreview ? 'Local property changes' : 'Local text changes'}</span>}{details && <span className="status-detail">{count} layers · revision {state.manifest?.taskRevision ?? 0}</span>}{warning && <span className="warning">{warning}</span>}{state.error && <span role="alert">{state.error}</span>}</div>;
}
