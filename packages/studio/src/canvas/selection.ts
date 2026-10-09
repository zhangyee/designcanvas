export function groupAvailability(selection: { parentId?: string }[]): { enabled: boolean; reason?: string } {
  if (selection.length < 2) return { enabled: false, reason: 'SELECT_TWO_LAYERS' };
  if (new Set(selection.map(layer => layer.parentId)).size !== 1) return { enabled: false, reason: 'SAME_PARENT_REQUIRED' };
  return { enabled: true };
}
export function layerWarning(count: number): string | undefined { return count >= 3000 ? 'LAYER_LIMIT' : count >= 1000 ? 'PERFORMANCE_WARNING' : undefined; }
