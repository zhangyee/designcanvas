import { expect, it } from 'vitest';
import type { TaskReadView } from '@designcanvas/core';
import { board } from './editing-fixture.js';
import { zoomAt, fitBounds, artboardLayouts } from '../src/canvas/viewport.js';

// These catch zoom drifting away from the cursor, clipped negative placements,
// fixed-stride overlap of wide boards, and accidental rewriting of stored homes.
it('keeps the world point beneath the cursor when zooming and clamps the zoom', () => {
  expect(zoomAt({ x: 30, y: -40, zoom: .5 }, { x: 130, y: 160 }, 2)).toEqual({ x: -270, y: -640, zoom: 2 });
  expect(zoomAt({ x: 0, y: 0, zoom: 1 }, { x: 0, y: 0 }, 10).zoom).toBe(8);
  expect(zoomAt({ x: 0, y: 0, zoom: 1 }, { x: 0, y: 0 }, .001).zoom).toBe(.1);
});
it('fits negative mixed-size bounds with equal padding and centered spare room', () => {
  expect(fitBounds({ x: -500, y: -200, width: 1800, height: 600 }, { width: 1000, height: 800 }, 50)).toEqual({ x: 300, y: 350, zoom: .5 });
});
it('lays absent homes out using actual widths and avoids a stored home without moving it', () => {
  const a = { ...board(), width: 1400 }; const b = { ...board(), width: 320 }; const c = board(); c.projectData.dcCanvas = { x: -200, y: 90 };
  const manifest = { variants: [{ id: 'variant', artboards: [a, b, c] }] } as unknown as TaskReadView;
  expect(artboardLayouts(manifest, { [a.id]: a, [b.id]: b, [c.id]: c })).toEqual([
    { id: a.id, variantId: 'variant', x: 648, y: 0, width: 1400, height: 600 },
    { id: b.id, variantId: 'variant', x: 2096, y: 0, width: 320, height: 600 },
    { id: c.id, variantId: 'variant', x: -200, y: 90, width: 800, height: 600 },
  ]);
  expect(c.projectData.dcCanvas).toEqual({ x: -200, y: 90 });
});

it('puts nonempty variants in distinct rows with source screen-constant section spacing', () => {
  const a = board(); const b = board(); const explicit = board(); explicit.projectData.dcCanvas = { x: -80, y: -90 };
  const manifest = { variants: [{ id: 'one', name: 'One', artboards: [a] }, { id: 'empty', artboards: [] }, { id: 'two', name: 'Two', artboards: [b, explicit] }] } as unknown as TaskReadView;
  const layouts = artboardLayouts(manifest, { [a.id]: a, [b.id]: b, [explicit.id]: explicit });
  expect(layouts[1]).toMatchObject({ x: 0, y: 775 });
  expect(layouts[2]).toMatchObject({ x: -80, y: -90 });
  expect(explicit.projectData.dcCanvas).toEqual({ x: -80, y: -90 });
});

it('rejects invalid UI preferences, clamps finite saved zoom, and keys by both project and task', async () => {
  const { readViewportPreference, viewportPreferenceKey } = await import('../src/canvas/useViewport.js');
  expect(readViewportPreference('broken')).toBeUndefined();
  expect(readViewportPreference('{"x":null,"y":0,"zoom":1}')).toBeUndefined();
  expect(readViewportPreference('{"x":1,"y":2,"zoom":0.01,"theme":"warm"}')).toEqual({ x: 1, y: 2, zoom: .1, theme: 'warm' });
  expect(viewportPreferenceKey('project-a', 'task-a')).not.toBe(viewportPreferenceKey('project-b', 'task-a'));
  expect(viewportPreferenceKey('project-a', 'task-a')).not.toBe(viewportPreferenceKey('project-a', 'task-b'));
});
