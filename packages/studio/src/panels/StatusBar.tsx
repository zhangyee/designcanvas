import type { StudioState } from '../state/studio-store.js';
import { layerWarning } from '../canvas/selection.js';
export function StatusBar({ state }: { state: StudioState }) {
  const count = state.active?.nodes.length ?? 0; const warning = layerWarning(count);
  return <footer><span role="status">{state.status}</span><span>{count} layers · revision {state.manifest?.taskRevision ?? 0}</span>{warning && <span className="warning">{warning}</span>}{state.error && <span role="alert">{state.error}</span>}</footer>;
}
