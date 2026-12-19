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
      { id: 'missing', variantId: 'first', x: 208, y: 0, width: 800, height: 600 },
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

it('groups by first use and wraps mixed-width artboards while preserving manifest order', () => {
  const entry = (group: string, width: number, height: number) => {
    const artboard = { ...board(), width, height };
    artboard.projectData.dcCanvas = { group };
    return artboard;
  };
  const overview = entry('Navigation', 700, 400);
  const users = entry('Users', 840, 700);
  const menu = entry(' Navigation ', 300, 300);
  const detail = entry('Navigation', 3800, 500);
  const artboards = [overview, users, menu, detail];
  const manifest = { name: 'Task', variants: [{ id: 'variant', name: 'Variant', artboards }] } as unknown as core.TaskReadView;
  const layouts = sectionLayouts(manifest, Object.fromEntries(artboards.map(artboard => [artboard.id, artboard])))[0]!.boards;
  const [overviewLayout, usersLayout, menuLayout, detailLayout] = layouts;
  expect(layouts.map(artboard => artboard.id)).toEqual(artboards.map(artboard => artboard.id));
  expect(overviewLayout).toMatchObject({ x: 0, y: 0 });
  expect(menuLayout).toMatchObject({ x: 748, y: 0 });
  expect(detailLayout!.x).toBe(0);
  expect(detailLayout!.y).toBeGreaterThan(overviewLayout!.height);
  expect(usersLayout!.x).toBe(0);
  expect(usersLayout!.y - detailLayout!.y - detailLayout!.height).toBeGreaterThan(detailLayout!.y - overviewLayout!.height);
});

it('wraps legacy layouts and keeps explicit and partial coordinates', () => {
  const artboards = Array.from({ length: 8 }, () => board());
  const [first, , , , wrapped, fixed, onlyX, onlyY] = artboards;
  fixed!.projectData.dcCanvas = { x: 0, y: 70 };
  onlyX!.projectData.dcCanvas = { x: -930 };
  onlyY!.projectData.dcCanvas = { y: 1640 };
  const manifest = { name: 'Task', variants: [{ id: 'variant', name: 'Variant', artboards }] } as unknown as core.TaskReadView;
  const layouts = sectionLayouts(manifest, Object.fromEntries(artboards.map(artboard => [artboard.id, artboard])))[0]!.boards;
  expect(layouts[0]!.x).toBeGreaterThanOrEqual(fixed!.width);
  expect(layouts[4]!.y).toBeGreaterThan(first!.height);
  expect(layouts[4]!.x).toBeLessThan(layouts[0]!.x);
  expect(layouts[5]).toMatchObject({ x: 0, y: 70 });
  expect(layouts[6]).toMatchObject({ x: -930 });
  expect(layouts[7]).toMatchObject({ y: 1640 });
  expect(wrapped!.projectData.dcCanvas).toBeUndefined();
  expect(onlyX!.projectData.dcCanvas).toEqual({ x: -930 });
  expect(onlyY!.projectData.dcCanvas).toEqual({ y: 1640 });
});

it('uses a lower row when a manually placed artboard in another group blocks the full first row', () => {
  const automatic = board(), manual = { ...board(), width: 4600 };
  automatic.projectData.dcCanvas = { group: 'Users' };
  manual.projectData.dcCanvas = { group: 'Workspaces', x: 0, y: 0 };
  const manifest = { name: 'Task', variants: [{ id: 'variant', name: 'Variant', artboards: [automatic, manual] }] } as unknown as core.TaskReadView;
  const [automaticLayout, manualLayout] = sectionLayouts(manifest, { [automatic.id]: automatic, [manual.id]: manual })[0]!.boards;
  expect(automaticLayout).toMatchObject({ x: 0, y: manual.height + 80 });
  expect(manualLayout).toMatchObject({ x: 0, y: 0 });
  expect(manual.projectData.dcCanvas).toEqual({ group: 'Workspaces', x: 0, y: 0 });
});

it('fits partial homes around their neighbors while preserving the recorded axis', () => {
  const first = board(), onlyX = board(), onlyY = board(), last = board();
  first.projectData.dcCanvas = { group: 'Users' };
  onlyX.projectData.dcCanvas = { group: 'Users', x: 0 };
  onlyY.projectData.dcCanvas = { group: 'Workspaces', y: 0 };
  last.projectData.dcCanvas = { group: 'Workspaces' };
  const artboards = [first, onlyX, onlyY, last];
  const manifest = { name: 'Task', variants: [{ id: 'variant', name: 'Variant', artboards }] } as unknown as core.TaskReadView;
  const [firstLayout, xLayout, yLayout, lastLayout] = sectionLayouts(manifest, Object.fromEntries(artboards.map(artboard => [artboard.id, artboard])))[0]!.boards;
  expect(xLayout).toMatchObject({ x: 0 });
  expect(xLayout!.y).toBeGreaterThan(firstLayout!.y + firstLayout!.height);
  expect(yLayout).toMatchObject({ y: 0 });
  expect(yLayout!.x).toBeGreaterThan(firstLayout!.x + firstLayout!.width);
  for (const partial of [xLayout!, yLayout!]) {
    const overlap = lastLayout!.x < partial.x + partial.width && lastLayout!.x + lastLayout!.width > partial.x &&
      lastLayout!.y < partial.y + partial.height && lastLayout!.y + lastLayout!.height > partial.y;
    expect(overlap).toBe(false);
  }
  expect(onlyX.projectData.dcCanvas).toEqual({ group: 'Users', x: 0 });
  expect(onlyY.projectData.dcCanvas).toEqual({ group: 'Workspaces', y: 0 });
});

it('a far-away fixed board does not consume a slot in its functional group', () => {
  const first = board(), manual = board(), second = board(), later = board();
  for (const item of [first, second]) item.projectData.dcCanvas = { group: 'Users' };
  manual.projectData.dcCanvas = { group: 'Users', x: 5000, y: 4000 };
  later.projectData.dcCanvas = { group: 'Workspaces' };
  const artboards = [first, manual, second, later];
  const manifest = { name: 'Task', variants: [{ id: 'variant', name: 'Variant', artboards }] } as unknown as core.TaskReadView;
  const layouts = sectionLayouts(manifest, Object.fromEntries(artboards.map(artboard => [artboard.id, artboard])))[0]!.boards;
  expect(layouts[1]).toMatchObject({ x: 5000, y: 4000 });
  expect(layouts[2]).toMatchObject({ x: 848, y: 0 });
  expect(layouts[3]).toMatchObject({ x: 0, y: 744 });
});

it('a following automatic artboard avoids an earlier inferred partial position', () => {
  const first = board(), onlyX = board(), last = board();
  onlyX.projectData.dcCanvas = { x: 1696 };
  const artboards = [first, onlyX, last];
  const manifest = { name: 'Task', variants: [{ id: 'variant', name: 'Variant', artboards }] } as unknown as core.TaskReadView;
  const layouts = sectionLayouts(manifest, Object.fromEntries(artboards.map(artboard => [artboard.id, artboard])))[0]!.boards;
  expect(layouts[1]).toMatchObject({ x: 1696, y: 0 });
  expect(layouts[2]).toMatchObject({ x: 2544, y: 0 });
});

it('reserves a later variant’s manually fixed world position before its earlier variants wrap', () => {
  const automatic = Array.from({ length: 4 }, () => ({ ...board(), width: 1440, height: 900 }));
  const manual = { ...board(), width: 1440, height: 900 };
  manual.projectData.dcCanvas = { x: 0, y: 1075 };
  const manifest = { name: 'Task', variants: [
    { id: 'one', name: 'One', artboards: automatic },
    { id: 'two', name: 'Two', artboards: [manual] },
  ] } as unknown as core.TaskReadView;
  const documents = Object.fromEntries([...automatic, manual].map(artboard => [artboard.id, artboard]));
  const [one, two] = sectionLayouts(manifest, documents);
  expect(one!.boards[3]).toMatchObject({ x: 1488, y: 980 });
  expect(two!.boards[0]).toMatchObject({ x: 0, y: 1075 });
});
