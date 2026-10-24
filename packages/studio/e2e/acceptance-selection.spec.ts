import type { Locator, Page } from '@playwright/test';
import { test, expect, core, ids, taskAction } from './fixture.js';
import { rootComponent } from '../src/editor/commands.js';

type Design = { project: core.ProjectContext; taskId: string; artboard: core.ArtboardDocumentV1 };
const transform = (page: Page) => page.locator('.canvas-world').evaluate(element => getComputedStyle(element).transform);
const pageScroll = (page: Page) => page.evaluate(() => ({ x: scrollX, y: scrollY }));
async function replace(design: Design, artboard: core.ArtboardDocumentV1) {
  const manifest = await core.readTask(design.project, design.taskId);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: manifest.taskRevision, operations: [{ type: 'artboard.replace', artboard }] });
}
async function readBoard(design: Design) {
  const manifest = await core.readTask(design.project, design.taskId);
  const ref = manifest.variants.flatMap(variant => variant.artboards).find(board => board.id === design.artboard.id)!;
  return JSON.parse(Buffer.from(await core.getObject(core.openTask(design.project, design.taskId), ref.object)).toString()) as core.ArtboardDocumentV1;
}
async function longHierarchy(design: Design) {
  const document = structuredClone(design.artboard); const root = rootComponent(document);
  const children = root.components as core.JsonValue[];
  const prefix = Array.from({ length: 28 }, (_, index) => {
    const id = crypto.randomUUID(); document.nodes.push({ id, hidden: false, locked: false, semanticRole: `Earlier ${index}` });
    return { tagName: 'div', attributes: { 'data-dc-id': id }, style: { position: 'absolute', left: index ? '500px' : '200px', top: index ? '400px' : '100px', width: index ? '10px' : '100px', height: index ? '10px' : '40px' } };
  });
  const nested = crypto.randomUUID(); const destination = crypto.randomUUID();
  document.nodes.push({ id: ids[2]!, hidden: false, locked: false, semanticRole: 'Outer group' }, { id: nested, hidden: false, locked: false, semanticRole: 'Inner group' }, { id: destination, hidden: false, locked: false, semanticRole: 'Destination group' });
  root.components = [...prefix, { tagName: 'section', attributes: { 'data-dc-id': ids[2]! }, components: [{ tagName: 'section', attributes: { 'data-dc-id': nested }, components: [children[0]!] }] }, { tagName: 'section', attributes: { 'data-dc-id': destination }, components: [children[1]!] }];
  await replace(design, document); return { nested, destination, early: prefix[0]!.attributes['data-dc-id'] };
}
async function inTreeViewport(tree: Locator, id: string) {
  return tree.evaluate((element, id) => {
    const row = element.querySelector<HTMLElement>(`[data-layer-row="${id}"]`); if (!row) return false;
    const viewport = element.getBoundingClientRect(); const rect = row.getBoundingClientRect();
    const dock = element.closest<HTMLElement>('.dock-content')!; const dockBounds = dock.getBoundingClientRect();
    const top = Math.max(viewport.top + element.clientTop, dockBounds.top + dock.clientTop);
    const bottom = Math.min(viewport.top + element.clientTop + element.clientHeight, dockBounds.top + dock.clientTop + dock.clientHeight);
    return rect.top >= top && rect.bottom <= bottom;
  }, id);
}
async function blankClick(page: Page) { await page.mouse.click(20, 1000); }

// Missing reveal must fail even though the selected row exists in the DOM.
test('canvas selection reveals a deep offscreen row only inside the hierarchy without changing view or focus', async ({ page, design }) => {
  await longHierarchy(design); await design.open({ layersExpanded: false });
  const tree = page.getByRole('tree', { name: 'Artboards and layers' });
  await expect(tree.locator(`[data-layer-id="${ids[0]}"]`)).toHaveCount(0);
  await tree.evaluate(element => { element.scrollTop = 0; });
  await page.locator('.gjs-frame').focus();
  const before = { transform: await transform(page), scroll: await pageScroll(page), dockScroll: await page.locator('.dock-content').evaluate(element => element.scrollTop) };
  await page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`).click();
  await expect(tree.locator(`[data-layer-id="${ids[0]}"]`)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => inTreeViewport(tree, ids[0]!)).toBe(true);
  expect(await tree.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  expect(await transform(page)).toBe(before.transform); expect(await pageScroll(page)).toEqual(before.scroll);
  expect(await page.locator('.dock-content').evaluate(element => element.scrollTop)).toBe(before.dockScroll);
  expect(await page.evaluate(() => document.activeElement === document.querySelector('.gjs-frame'))).toBe(true);
  // Nearest reveal does not put the selected row at the top of this scrollport.
  const remaining = await tree.evaluate((element, id) => element.querySelector(`[data-layer-row="${id}"]`)!.getBoundingClientRect().top - element.getBoundingClientRect().top, ids[0]!);
  expect(remaining).toBeGreaterThan(150);
});

test('canvas selection reveals the row through both hierarchy and outer dock after native inspector scrolling', async ({ page, design }) => {
  await page.setViewportSize({ width: 1600, height: 450 });
  await longHierarchy(design); await design.open({ layersExpanded: false });
  const tree = page.getByRole('tree', { name: 'Artboards and layers' }); const dock = page.locator('.dock-content');
  const frame = page.frameLocator('.gjs-frame');
  await frame.locator(`[data-dc-id="${ids[1]}"]`).click();
  const text = page.getByLabel('Text content', { exact: true });
  // Native control focus and wheel scroll the inspector independently of its
  // hierarchy, which can still contain the selected row while fully clipped.
  await text.click(); await text.fill('Cancelled inspector draft'); await text.press('Escape');
  await dock.hover({ position: { x: 290, y: 390 } }); await page.mouse.wheel(0, 400);
  await expect.poll(() => dock.evaluate(element => element.scrollTop)).toBeGreaterThan(300);
  await expect.poll(() => inTreeViewport(tree, ids[1]!)).toBe(false);
  const before = { transform: await transform(page), scroll: await pageScroll(page) };
  await frame.locator(`[data-dc-id="${ids[0]}"]`).click();
  await expect(tree.locator(`[data-layer-id="${ids[0]}"]`)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => inTreeViewport(tree, ids[0]!)).toBe(true);
  expect(await tree.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  expect(await transform(page)).toBe(before.transform); expect(await pageScroll(page)).toEqual(before.scroll);
  expect(await page.evaluate(() => document.activeElement === document.querySelector('.gjs-frame'))).toBe(true);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});

test('canvas Shift-click reveals the newly added deep row while retaining the early selection and view ownership', async ({ page, design }) => {
  const { early } = await longHierarchy(design); await design.open({ layersExpanded: false });
  const tree = page.getByRole('tree', { name: 'Artboards and layers' });
  const frame = page.frameLocator('.gjs-frame');
  await frame.locator(`[data-dc-id="${early}"]`).click();
  await expect(tree.locator(`[data-layer-id="${early}"]`)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => inTreeViewport(tree, early)).toBe(true);
  await expect(tree.locator(`[data-layer-id="${ids[0]}"]`)).toHaveCount(0);
  const before = { transform: await transform(page), scroll: await pageScroll(page), dockScroll: await page.locator('.dock-content').evaluate(element => element.scrollTop) };
  expect(await page.evaluate(() => document.activeElement === document.querySelector('.gjs-frame'))).toBe(true);
  await frame.locator(`[data-dc-id="${ids[0]}"]`).click({ modifiers: ['Shift'] });
  await expect(tree.locator(`[data-layer-id="${early}"]`)).toHaveAttribute('aria-pressed', 'true');
  await expect(tree.locator(`[data-layer-id="${ids[0]}"]`)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => inTreeViewport(tree, ids[0]!)).toBe(true);
  expect(await transform(page)).toBe(before.transform); expect(await pageScroll(page)).toEqual(before.scroll);
  expect(await page.locator('.dock-content').evaluate(element => element.scrollTop)).toBe(before.dockScroll);
  expect(await page.evaluate(() => document.activeElement === document.querySelector('.gjs-frame'))).toBe(true);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
  // No added ID on refresh: reveal the retained selection whose ancestry changed,
  // even when the most recently Shift-added ID is another selected node.
  const current = await readBoard(design); const root = rootComponent(current);
  const components = root.components as { attributes: Record<string, string>; components?: core.JsonValue[] }[];
  const retained = components.find(component => component.attributes['data-dc-id'] === early)!;
  const destination = components.at(-1)!;
  destination.components!.push(retained); root.components = components.filter(component => component !== retained);
  await replace(design, current);
  await expect(frame.locator(`[data-dc-id="${destination.attributes['data-dc-id']}"] > [data-dc-id="${early}"]`)).toBeVisible();
  await expect(tree.locator(`[data-layer-id="${early}"]`)).toHaveAttribute('aria-pressed', 'true');
  await expect(tree.locator(`[data-layer-id="${ids[0]}"]`)).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => inTreeViewport(tree, early)).toBe(true);
  expect(await transform(page)).toBe(before.transform); expect(await pageScroll(page)).toEqual(before.scroll);
});

test('retained selection reveals after external reparenting and unrelated refresh preserves manual scroll and disclosure', async ({ page, design }) => {
  const { destination } = await longHierarchy(design); await design.open({ layersExpanded: false });
  const tree = page.getByRole('tree', { name: 'Artboards and layers' });
  await page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`).click();
  await expect(tree.locator(`[data-layer-id="${ids[0]}"]`)).toHaveAttribute('aria-pressed', 'true');
  await tree.evaluate(element => { element.scrollTop = 0; });
  const current = await readBoard(design); const groups = rootComponent(current).components as { attributes: Record<string, string>; components?: core.JsonValue[] }[];
  const outer = groups.find(group => group.attributes['data-dc-id'] === ids[2])!;
  const inner = outer.components![0] as { components: core.JsonValue[] };
  groups.find(group => group.attributes['data-dc-id'] === destination)!.components!.push(...inner.components); inner.components = [];
  const before = await transform(page); await replace(design, current);
  await expect(page.frameLocator('.gjs-frame').locator(`[data-dc-id="${destination}"] > [data-dc-id="${ids[0]}"]`)).toBeVisible();
  await expect.poll(() => inTreeViewport(tree, ids[0]!)).toBe(true); expect(await transform(page)).toBe(before);
  // A selected but mounted offscreen row must not pull manual scroll back on
  // an unrelated style refresh, even while all its ancestors remain expanded.
  await tree.evaluate(element => { element.scrollTop = 0; });
  let manifest = await core.readTask(design.project, design.taskId);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: manifest.taskRevision, operations: [{ type: 'node.patch', artboardId: current.id, nodeId: ids[1]!, path: ['style', 'color'], value: 'red' }] });
  await expect(page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[1]}"]`)).toHaveCSS('color', 'rgb(255, 0, 0)');
  await expect(tree.locator(`[data-layer-id="${ids[0]}"]`)).toHaveAttribute('aria-pressed', 'true');
  expect(await tree.evaluate(element => element.scrollTop)).toBe(0);
  await tree.getByRole('button', { name: 'Collapse Destination group', exact: true }).click();
  await tree.evaluate(element => { element.scrollTop = 50; }); const manual = await tree.evaluate(element => element.scrollTop);
  manifest = await core.readTask(design.project, design.taskId);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: manifest.taskRevision, operations: [{ type: 'node.patch', artboardId: current.id, nodeId: ids[1]!, path: ['style', 'color'], value: 'blue' }] });
  await expect(page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[1]}"]`)).toHaveCSS('color', 'rgb(0, 0, 255)');
  await expect(tree.getByRole('button', { name: 'Expand Destination group', exact: true })).toHaveCount(1);
  await expect(tree.locator(`[data-layer-id="${ids[0]}"]`)).toHaveCount(0);
  expect(await tree.evaluate(element => element.scrollTop)).toBe(manual);
});

test('only an empty outer Select click dismisses the dock, without returning focus to a hidden menu', async ({ page, design }) => {
  await design.open(); const dock = page.getByRole('complementary', { name: 'Design properties' });
  await page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`).click();
  await expect(page.getByLabel('Text content', { exact: true })).toHaveValue('Layer 1');
  // A blank artboard is still board selection and keeps the dock open.
  await page.frameLocator('.gjs-frame').locator('body').click({ position: { x: 700, y: 500 } });
  await expect(dock).toBeVisible(); await expect(page.getByLabel('Artboard width', { exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Tweaks', exact: true }).click(); await expect(dock).toBeVisible();
  await page.getByRole('tab', { name: 'Properties', exact: true }).click();
  await page.getByRole('textbox', { name: 'Task title', exact: true }).click(); await expect(dock).toBeVisible();
  await page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`).click();
  const before = await transform(page); await blankClick(page);
  await expect(dock).toHaveCount(0); await expect(page.locator('.canvas-artboard.dc-selected')).toHaveCount(0);
  expect(await transform(page)).toBe(before); expect(await pageScroll(page)).toEqual({ x: 0, y: 0 });
  expect(await page.getByRole('button', { name: 'Task menu', exact: true }).evaluate(element => element === document.activeElement)).toBe(false);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});

test('Select, Hand and middle pan retain the dock and layer selection while moving the view', async ({ page, design }) => {
  await design.open(); const row = page.locator(`[data-layer-id="${ids[0]}"]`);
  await page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`).click();
  const initial = await transform(page);
  await page.mouse.move(20, 1000); await page.mouse.down({ button: 'middle' }); await page.mouse.move(50, 1020); await page.mouse.up({ button: 'middle' });
  expect(await transform(page)).not.toBe(initial); await expect(row).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('complementary', { name: 'Design properties' })).toBeVisible();
  await page.getByRole('button', { name: 'Hand', exact: true }).click(); const middle = await transform(page);
  await page.mouse.move(20, 1000); await page.mouse.down(); await page.mouse.move(50, 1020); await page.mouse.up();
  expect(await transform(page)).not.toBe(middle); await expect(row).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('complementary', { name: 'Design properties' })).toBeVisible();
  await page.getByRole('button', { name: 'Select', exact: true }).click(); const hand = await transform(page);
  await page.mouse.move(20, 1000); await page.mouse.down(); await page.mouse.move(50, 1020); await page.mouse.up();
  expect(await transform(page)).not.toBe(hand); await expect(row).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('complementary', { name: 'Design properties' })).toBeVisible();
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});

for (const kind of ['artboard', 'layer'] as const) test(`a dirty ${kind} width commits once and clears selection through a pending background dismissal`, async ({ page, design }) => {
  await design.open();
  if (kind === 'layer') await page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`).click();
  const width = page.getByLabel(kind === 'artboard' ? 'Artboard width' : 'Width', { exact: true });
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }); let submitted = 0;
  await page.route('**/commands', async route => {
    if (route.request().postDataJSON().command === 'transaction apply') { submitted++; await held; }
    await route.continue();
  });
  await width.fill(kind === 'artboard' ? '900' : '200px'); await blankClick(page);
  try {
    await expect.poll(() => submitted).toBe(1);
    await expect(page.getByRole('complementary', { name: 'Design properties' })).toHaveCount(0);
  } finally { release(); }
  const savedWidth = async () => { const board = await readBoard(design); return kind === 'artboard' ? String(board.width) : String((rootComponent(board).components as { style: { width: string } }[])[0]!.style.width); };
  await expect.poll(savedWidth).toBe(kind === 'artboard' ? '900' : '200px');
  await expect(page.getByRole('status')).toHaveText('saved');
  await expect(page.getByRole('complementary', { name: 'Design properties' })).toHaveCount(0);
  await expect(page.locator('.canvas-artboard.dc-selected')).toHaveCount(0);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2); expect(submitted).toBe(1);
  // Reopening must show artboard properties, proving the store selection cleared
  // even though the blur commit held its pending guard when dismissal began.
  await (await taskAction(page, 'Properties')).click();
  await expect(page.getByLabel('Artboard width', { exact: true })).toHaveValue(kind === 'artboard' ? '900' : '800');
  await expect(page.locator(`[data-layer-id="${ids[0]}"]`)).toHaveAttribute('aria-pressed', 'false');
  await (await taskAction(page, 'Undo')).click();
  await expect.poll(savedWidth).toBe(kind === 'artboard' ? '800' : '100px');
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(3);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});
