import type { StudioState } from '../state/studio-store.js';
import { layerWarning } from '../canvas/selection.js';
export function StatusBar({ state }: { state: StudioState }) {
  const count = state.active?.nodes.length ?? 0; const warning = layerWarning(count);
  return <div className="studio-status"><span role="status" title={`Save status: ${state.status}`} className={`save-status save-${state.status}`}>{state.status}</span><span className="status-detail">{count} layers · revision {state.manifest?.taskRevision ?? 0}</span>{warning && <span className="warning">{warning}</span>}{state.error && <span role="alert">{state.error}</span>}</div>;
}
