export interface ViewState {
  activeArtboardId?: string | undefined;
  selectedNodeIds: string[];
  selectedCanvasItemIds?: string[];
  visibleArtboardIds: string[];
  dirty: boolean;
}
export interface ViewStateStore {
  setViewState(taskId: string, input: ViewState): void;
  getViewState(taskId: string): ViewState | undefined;
  dispose(): void;
}
/** One store per project app, never a CLI-process cache or a disk projection. */
export function createViewState(): ViewStateStore {
  const states = new Map<string, ViewState>();
  return {
    setViewState(taskId, input) { states.set(taskId, structuredClone(input)); },
    getViewState(taskId) { const state = states.get(taskId); return state === undefined ? undefined : structuredClone(state); },
    dispose() { states.clear(); },
  };
}
