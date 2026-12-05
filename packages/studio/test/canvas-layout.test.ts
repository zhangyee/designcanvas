import { expect, it } from 'vitest';
import * as core from '@designcanvas/core';
import { sectionLayouts } from '../src/canvas/sections.js';
import { board } from './editing-fixture.js';

it.each([1, 0.5, 2])('shares canonical mixed, manual, missing-document and intervariant layout at zoom %s', zoom => {
  const a = board(), b = board(), c = board();
  a.width = 100; a.height = 80; a.projectData.dcCanvas = { x: -50, y: -30 };
  b.width = 150; b.height = 120; b.projectData.dcCanvas = { x: 10, y: 20 };
  c.width = 75; c.height = 90;
  const manifest = { name: 'Task', variants: [
    { id: 'empty', name: 'Empty', artboards: [] },
    { id: 'first', name: 'First', artboards: [{ id: a.id }, { id: b.id }, { id: 'missing' }] },
    { id: 'second', name: 'Second', artboards: [{ id: c.id }] },
  ] } as core.TaskReadView;
  const documents = { [a.id]: a, [b.id]: b, [c.id]: c };
  const expected = [
    { id: 'first', title: 'First', subtitle: 'Task', x: -50, y: -30 - 95 / zoom, boards: [
      { id: a.id, variantId: 'first', x: -50, y: -30, width: 100, height: 80 },
      { id: b.id, variantId: 'first', x: 10, y: 20, width: 150, height: 120 },
      { id: 'missing', variantId: 'first', x: 346, y: 0, width: 800, height: 600 },
    ] },
    { id: 'second', title: 'Second', subtitle: 'Task', x: 0, y: 600 + 80 / zoom, boards: [
      { id: c.id, variantId: 'second', x: 0, y: 600 + 175 / zoom, width: 75, height: 90 },
    ] },
  ];
  // A missing shared helper must fail before moving the existing Studio algorithm.
  const shared = (core as typeof core & { canonicalCanvasSections?: typeof sectionLayouts }).canonicalCanvasSections;
  expect(shared).toBeTypeOf('function'); expect(shared!(manifest, documents, zoom)).toEqual(expected);
  expect(sectionLayouts(manifest, documents, zoom)).toEqual(expected);
});
