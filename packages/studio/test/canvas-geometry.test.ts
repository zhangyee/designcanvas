import { expect, it } from 'vitest';
import { snapArtboard } from '../src/canvas/geometry.js';
it('snaps an artboard center independently of its edges', () => {
  const result = snapArtboard({ x: 302, y: 0, width: 200, height: 100 }, [{ x: 0, y: 300, width: 800, height: 600 }], 5);
  expect(result.x).toBe(300); expect(result.guides).toContainEqual({ axis: 'x', position: 400 });
});
