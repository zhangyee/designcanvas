import { expect, it } from 'vitest';
import { nearestStableNode } from '../src/annotations/hit-test.js';
import { annotationMetadata, detectAnnotationAdapter } from '../src/annotations/surface.js';
import { ids } from './editing-fixture.js';

it('emits only minimal metadata and no annotation body, canvas or history', async () => {
  const surface = await import('../src/annotations/surface.js');
  expect(surface.annotationMetadata({ project: 'p', task: 't', variant: 'v', artboard: 'a', node: 'n', revision: 4, label: 'Buy button', canvas: 'private', body: 'private', history: [] } as never)).toEqual({ project: 'p', task: 't', variant: 'v', artboard: 'a', node: 'n', revision: 4, label: 'Buy button' });
});
it('ignores unrecognized IDs, uses the nearest canonical ancestor and keeps labels short', () => {
  const outer = document.createElement('div'); outer.dataset.dcId = ids[0];
  const inner = document.createElement('span'); inner.dataset.dcId = 'not-canonical'; outer.append(inner);
  expect(nearestStableNode(inner, new Set(ids))).toBe(outer);
  expect(nearestStableNode(inner, new Set())).toBeUndefined();
  expect(annotationMetadata({ project: 'p', task: 't', variant: 'v', artboard: 'a', revision: 2, label: 'x'.repeat(200) }).label).toHaveLength(80);
  expect(detectAnnotationAdapter({})).toBeUndefined();
});
it('clamps region coordinates to logical artboard coordinates', async () => {
  const hitTest = await import('../src/annotations/hit-test.js');
  expect(hitTest.logicalRegion({ x: 90, y: 70, width: 150, height: 100 }, { x: 100, y: 80, width: 400, height: 300 }, { width: 800, height: 600 })).toEqual({ x: 0, y: 0, width: 280, height: 180 });
});
