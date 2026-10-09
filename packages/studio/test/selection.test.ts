import { expect, it } from 'vitest';
import { groupAvailability, layerWarning } from '../src/canvas/selection.js';
it('disables grouping across parents and explains why', () => {
  expect(groupAvailability([{ parentId: 'a' }, { parentId: 'b' }])).toEqual({ enabled: false, reason: 'SAME_PARENT_REQUIRED' });
  expect(groupAvailability([{ parentId: 'a' }, { parentId: 'a' }])).toEqual({ enabled: true });
});
it('warns starting at exactly 1000 layers', () => {
  expect(layerWarning(999)).toBeUndefined(); expect(layerWarning(1000)).toBe('PERFORMANCE_WARNING'); expect(layerWarning(3000)).toBe('LAYER_LIMIT');
});
