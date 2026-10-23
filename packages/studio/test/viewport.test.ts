import { expect, it } from 'vitest';
import type { TaskReadView } from '@designcanvas/core';
import { board } from './editing-fixture.js';
import { zoomAt, fitBounds, artboardLayouts } from '../src/canvas/viewport.js';

// These catch zoom drifting away from the cursor, clipped negative placements,
// fixed-stride overlap of wide boards, and accidental rewriting of stored homes.
it('keeps the world point beneath the cursor when zooming and clamps the zoom', () => {
  expect(zoomAt({ x: 30, y: -40, zoom: .5 }, { x: 130, y: 160 }, 2)).toEqual({ x: -270, y: -640, zoom: 2 });
  expect(zoomAt({ x: 0, y: 0, zoom: 1 }, { x: 0, y: 0 }, 10).zoom).toBe(8);
  expect(zoomAt({ x: 0, y: 0, zoom: 1 }, { x: 0, y: 0 }, .001).zoom).toBe(.01);
});
it('fits negative mixed-size bounds with equal padding and centered spare room', () => {
  expect(fitBounds({ x: -500, y: -200, width: 1800, height: 600 }, { width: 1000, height: 800 }, 50)).toEqual({ x: 300, y: 350, zoom: .5 });
});
it('lays absent homes out using cumulative actual widths and preserves stored homes', () => {
  const a = { ...board(), width: 1400 }; const b = { ...board(), width: 320 }; const c = board(); c.projectData.dcCanvas = { x: -200, y: 90 };
  const manifest = { variants: [{ id: 'variant', artboards: [a, b, c] }] } as unknown as TaskReadView;
  expect(artboardLayouts(manifest, { [a.id]: a, [b.id]: b, [c.id]: c })).toEqual([
    { id: a.id, variantId: 'variant', x: 0, y: 0, width: 1400, height: 600 },
    { id: b.id, variantId: 'variant', x: 1448, y: 0, width: 320, height: 600 },
    { id: c.id, variantId: 'variant', x: -200, y: 90, width: 800, height: 600 },
  ]);
  expect(c.projectData.dcCanvas).toEqual({ x: -200, y: 90 });
});
