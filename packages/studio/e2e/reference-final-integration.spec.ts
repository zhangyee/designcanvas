import { test, expect, core, ids, taskAction, viewOptions, zoomControl } from './fixture.js';
import { board } from '../test/editing-fixture.js';
import { rootComponent } from '../src/editor/commands.js';
import type { Locator } from '@playwright/test';

async function ownsCenter(control: Locator) {
  await expect(control).toBeVisible();
  expect(await control.evaluate(element => { const r = element.getBoundingClientRect(); return element.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })).toBe(true);
}

for (const outcome of ['partial', 'success']) test(`export retains its pending lock and ${outcome} report through every popover dismissal`, async ({ page, design }) => {
  await design.open(); let requests = 0; let finish!: () => void;
  const held = new Promise<void>(resolve => { finish = resolve; });
  const manifest = await core.readTask(design.project, design.taskId); const boards = manifest.variants[0]!.artboards;
  await page.route('**/commands', async route => {
    if (route.request().postDataJSON().command !== 'export png') return route.continue();
    requests++; await held;
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, data: { taskRevision: 1, results: boards.map((item, index) => ({ artboardId: item.id, ok: index === 1 || outcome === 'success', destination: `/tmp/export/${item.id}.png`, ...(index || outcome === 'success' ? {} : { error: { code: 'DESTINATION_EXISTS', message: 'Existing file retained' } }) })) } }) });
  });
  const open = async () => { await (await taskAction(page, 'Export')).click(); };
  await open(); await page.getByLabel('Export scope', { exact: true }).selectOption('all'); await page.getByLabel('Export destination', { exact: true }).fill('/tmp/export');
  await page.getByRole('button', { name: 'Export artboards', exact: true }).click(); await expect.poll(() => requests).toBe(1);
  await page.keyboard.press('Escape'); await open();
  await expect(page.getByRole('status', { name: 'Export progress' })).toContainText('in progress');
  await expect(page.getByRole('button', { name: 'Export artboards', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Task menu', exact: true }).click(); await page.getByRole('button', { name: 'Versions', exact: true }).click(); await open();
  await expect(page.getByRole('button', { name: 'Export artboards', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Close export', exact: true }).click(); await open();
  await expect(page.getByRole('button', { name: 'Export artboards', exact: true })).toBeDisabled();
  await page.mouse.click(400, 100); finish(); await open();
  await expect(page.getByRole('status', { name: 'Export progress' })).toContainText(outcome === 'partial' ? '1 of 2' : '2 of 2');
  if (outcome === 'partial') await expect(page.getByText(/DESTINATION_EXISTS: Existing file retained/)).toBeVisible();
  await page.getByRole('button', { name: 'Close export', exact: true }).click(); await open();
  if (outcome === 'partial') await expect(page.getByText(/DESTINATION_EXISTS: Existing file retained/)).toBeVisible(); expect(requests).toBe(1);
});

for (const width of [650, 1097]) test(`primary controls and view popup own their pixels at ${width} with dock open and closed`, async ({ page, design }, testInfo) => {
  await page.setViewportSize({ width, height: 850 }); await design.open();
  for (const dockOpen of [true, false]) {
    const controls = page.getByLabel('Canvas view controls', { exact: true });
    await ownsCenter(controls.getByRole('button', { name: 'Preview prototype', exact: true }));
    await ownsCenter(controls.getByRole('button', { name: 'Properties', exact: true }));
    await ownsCenter(controls.getByRole('button', { name: /^Zoom:/ })); await viewOptions(page);
    const popup = page.getByRole('dialog', { name: 'View options' });
    for (const control of await popup.locator('button,input,select').all()) await ownsCenter(control);
    await page.screenshot({ path: testInfo.outputPath(`chrome-${width}-${dockOpen ? 'open' : 'closed'}.png`) });
    await page.keyboard.press('Escape');
    if (dockOpen) await controls.getByRole('button', { name: 'Properties', exact: true }).click();
  }
});

for (const mode of ['canvas', 'fullscreen'] as const) test(`static Play ${mode} owns initial focus and the toolbar/iframe Tab cycle`, async ({ page, design }) => {
  const next = structuredClone(design.artboard); const field = crypto.randomUUID();
  next.nodes.push({ id: field, hidden: false, locked: false });
  (rootComponent(next).components as core.JsonValue[]).push({ tagName: 'input', attributes: { 'data-dc-id': field, value: 'Static value' } });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: next }] });
  await design.open(); const editor = await page.locator('.gjs-frame').elementHandle();
  const play = page.getByLabel('Canvas view controls').getByRole('button', { name: 'Preview prototype', exact: true });
  await play.click(); await page.getByRole('button', { name: mode === 'canvas' ? 'Play on canvas' : 'Play full screen', exact: true }).click();
  const preview = page.locator('.prototype-preview');
  await expect(preview.getByRole('button', { name: 'Restart', exact: true })).toBeFocused();
  await expect(page.locator('.studio-workspace')).toHaveAttribute('inert', ''); await expect(page.locator('.studio-dock')).toHaveAttribute('inert', '');
  const input = page.frameLocator('.prototype-preview iframe').locator('input'); await expect(input).toBeVisible();
  await page.keyboard.press('Shift+Tab'); await expect(input).toBeFocused(); await page.keyboard.press('A'); await expect(input).toHaveValue('Static value');
  await page.keyboard.press('Tab'); await expect(preview.getByRole('button', { name: 'Restart', exact: true })).toBeFocused();
  await page.keyboard.press('Tab'); await expect(preview.getByRole('button', { name: 'Close preview', exact: true })).toBeFocused();
  await page.keyboard.press('Tab'); await expect(input).toBeFocused();
  await page.keyboard.press('Escape'); await expect(preview).toHaveCount(0); await expect(play).toBeFocused();
  expect(await editor!.evaluate(element => element === document.querySelector('.gjs-frame'))).toBe(true);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});

for (const menu of ['view', 'task']) test(`a property draft cancels before a background ${menu} menu can blur it`, async ({ page, design }) => {
  await design.open(); if (menu === 'view') await viewOptions(page); else await page.getByRole('button', { name: 'Task menu', exact: true }).click();
  const width = page.getByLabel('Artboard width', { exact: true }); await width.focus(); await width.fill('900'); await page.keyboard.press('Escape');
  await expect(width).toHaveValue('800'); await expect(width).toBeFocused(); await expect(page.locator('.gjs-frame')).toHaveCSS('width', '800px');
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
  const invoker = page.getByRole('button', { name: menu === 'view' ? /^Zoom:/ : 'Task menu', exact: true });
  await invoker.focus(); await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: menu === 'view' ? 'View options' : 'Task actions' })).toHaveCount(0); await expect(invoker).toBeFocused();
  await expect(page.getByLabel('Design properties', { exact: true })).toBeVisible();
});

test('one Escape closes keyboard-opened Focus above an already open view menu', async ({ page, design }) => {
  await design.open(); await viewOptions(page);
  const focus = page.getByRole('button', { name: 'Focus Page', exact: true }); await focus.focus(); await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Artboard focus preview' })).toBeVisible(); await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Artboard focus preview' })).toHaveCount(0); await expect(focus).toBeFocused();
});

for (const gesture of ['wheel', 'native']) test(`lower section heading remains cursor anchored during ${gesture} zoom`, async ({ page, design }) => {
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'variant.create', variantId: crypto.randomUUID(), artboards: [board()] }] });
  await design.open({ properties: false }); const zoom = await zoomControl(page); await zoom.fill('50'); await zoom.press('Enter'); await page.keyboard.press('Escape');
  const heading = page.locator('[data-dc-section]').nth(1); const before = (await heading.boundingBox())!; const point = { x: before.x + 20, y: before.y + 10 };
  await heading.evaluate((element, { gesture, point }) => {
    if (gesture === 'wheel') element.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, deltaY: -120 }));
    else for (const type of ['gesturestart', 'gesturechange', 'gestureend']) { const event = new Event(type, { bubbles: true, cancelable: true }); Object.assign(event, { clientX: point.x, clientY: point.y, scale: type === 'gesturestart' ? 1 : Math.exp(.18) }); element.dispatchEvent(event); }
  }, { gesture, point });
  await expect(page.getByRole('button', { name: 'Zoom: 60%', exact: true })).toBeVisible();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect.poll(async () => (await heading.boundingBox())!.y).toBeCloseTo(point.y + (before.y - point.y) * Math.exp(.18), 1);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});

test('hierarchy has one roving row and keyboard disclosure, selection and deliberate row actions', async ({ page, design }) => {
  const next = structuredClone(design.artboard); const root = rootComponent(next); root.components = [{ tagName: 'section', attributes: { 'data-dc-id': ids[2]! }, components: root.components! }];
  next.nodes.push({ id: ids[2]!, hidden: false, locked: false, semanticRole: 'Group' });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: next }] });
  await design.open({ layersExpanded: false }); const tree = page.getByRole('tree', { name: 'Artboards and layers' });
  const rows = tree.getByRole('treeitem'); const boardRow = rows.filter({ has: page.getByRole('button', { name: 'Page #1', exact: true }) }).first();
  await expect(tree.locator('[role=treeitem][tabindex="0"]')).toHaveCount(1); await boardRow.focus();
  await page.keyboard.press('ArrowDown'); const groupRow = page.locator(`[data-layer-row="${ids[2]}"]`).locator('..'); await expect(groupRow).toBeFocused();
  await page.keyboard.press('ArrowRight'); await expect(groupRow).toHaveAttribute('aria-expanded', 'true'); await page.keyboard.press('ArrowRight');
  const firstRow = page.locator(`[data-layer-row="${ids[0]}"]`).locator('..'); await expect(firstRow).toBeFocused(); await page.keyboard.press('Space'); await expect(firstRow).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Shift+ArrowDown'); const secondRow = page.locator(`[data-layer-row="${ids[1]}"]`).locator('..'); await expect(secondRow).toBeFocused(); await expect(firstRow).toHaveAttribute('aria-selected', 'true'); await expect(secondRow).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('F2'); await expect(secondRow.getByRole('button', { name: 'Hide Layer 2', exact: true })).toBeFocused(); await page.keyboard.press('Enter');
  await expect(secondRow.getByRole('button', { name: 'Show Layer 2', exact: true })).toBeVisible(); await page.keyboard.press('Escape'); await expect(secondRow).toBeFocused();
  await page.keyboard.press('F2'); await page.keyboard.press('Tab'); await expect(secondRow.getByRole('button', { name: 'Lock Layer 2', exact: true })).toBeFocused(); await page.keyboard.press('Enter');
  await expect(secondRow.getByRole('button', { name: 'Unlock Layer 2', exact: true })).toBeVisible(); await page.keyboard.press('Escape'); await expect(secondRow).toBeFocused();
  await page.keyboard.press('ArrowLeft'); await expect(groupRow).toBeFocused(); await page.keyboard.press('ArrowLeft'); await expect(groupRow).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Home'); await expect(boardRow).toBeFocused(); await page.keyboard.press('End'); await expect(rows.last()).toBeFocused();
  await expect(tree.locator('[role=treeitem][tabindex="0"]')).toHaveCount(1);
  await page.locator(`[data-layer-id="${ids[2]}"]`).click(); await page.keyboard.press('ArrowUp'); await expect(boardRow).toBeFocused();
  await page.keyboard.press('Tab'); await expect(page.getByText('Layer actions', { exact: true })).toBeFocused();
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(4);
});

test('board-only properties hide empty links while node navigation and existing links remain discoverable', async ({ page, design }) => {
  await design.open(); const links = page.getByRole('region', { name: 'Prototype links' }); await expect(links).toHaveCount(0);
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click(); await page.getByLabel('Navigate to artboard').selectOption({ label: 'Second' });
  await expect(page.getByRole('status')).toHaveText('saved'); await page.getByRole('button', { name: 'Page #1', exact: true }).click();
  await expect(links).toBeVisible(); await links.getByRole('button', { name: `Remove link ${ids[0]}`, exact: true }).click(); await expect(links).toHaveCount(0);
});

test('Play includes a projection without focusable content in both directions of its Tab cycle', async ({ page, design }) => {
  await design.open(); await page.getByLabel('Canvas view controls').getByRole('button', { name: 'Preview prototype', exact: true }).click();
  await page.getByRole('button', { name: 'Play on canvas', exact: true }).click();
  const preview = page.getByRole('dialog', { name: 'Prototype preview' }); const frame = preview.locator('iframe');
  await expect(page.frameLocator('.prototype-preview iframe').getByText('Layer 1', { exact: true })).toBeVisible();
  await page.keyboard.press('Shift+Tab'); await expect(frame).toBeFocused();
  await page.keyboard.press('Shift+Tab'); await expect(preview.getByRole('button', { name: 'Close preview' })).toBeFocused();
  await page.keyboard.press('Tab'); await expect(frame).toBeFocused(); await page.keyboard.press('Tab'); await expect(preview.getByRole('button', { name: 'Restart' })).toBeFocused();
});

for (const entry of ['toolbar', 'task', 'artboard']) test(`pending canonical edits disable ${entry} Play entry until saved`, async ({ page, design }) => {
  if (entry === 'artboard') {
    const second = (await core.readTask(design.project, design.taskId)).variants[0]!.artboards[1]!.id;
    await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: { ...design.artboard, interactions: [{ triggerNodeId: ids[0]!, event: 'click', action: { type: 'navigate', targetArtboardId: second } }] } }] });
  }
  await design.open();
  if (entry === 'toolbar') await page.getByLabel('Canvas view controls').getByRole('button', { name: 'Preview prototype', exact: true }).click();
  if (entry === 'task') {
    await page.getByRole('button', { name: 'Close properties', exact: true }).click();
    await page.getByRole('button', { name: 'Task menu', exact: true }).click();
    await page.getByRole('dialog', { name: 'Task actions' }).getByRole('button', { name: 'Preview prototype', exact: true }).click();
  }
  if (entry === 'artboard') { const play = page.getByRole('button', { name: 'Play Page', exact: true }); await play.focus(); await page.keyboard.press('Enter'); }
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }); let pending = false;
  await page.route('**/commands', async route => { if (route.request().postDataJSON().command === 'transaction apply') { pending = true; await held; } await route.continue(); });
  // Keyboard editing can leave the menu open. A title commit also covers the
  // quiet overview route with no inspector available.
  const title = page.getByRole('textbox', { name: 'Artboard title Page', exact: true }); await title.focus(); await title.fill('Edited page'); await page.keyboard.press('Enter');
  await expect.poll(() => pending).toBe(true);
  await expect(page.getByRole('button', { name: 'Play on canvas', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Play full screen', exact: true })).toBeDisabled();
  await expect(page.getByRole('dialog', { name: 'Prototype preview' })).toHaveCount(0); await expect(page.locator('.studio-workspace')).not.toHaveAttribute('inert');
  release(); await expect(page.getByRole('button', { name: 'Play on canvas', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Play on canvas', exact: true }).click(); await expect(page.getByRole('dialog', { name: 'Prototype preview' })).toBeVisible();
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(entry === 'artboard' ? 3 : 2);
});

test('the retained Properties toggle keeps keyboard focus when closing a pointer-selected board dock', async ({ page, design }) => {
  await design.open({ properties: false });
  await page.frameLocator('.gjs-frame').getByText('Layer 1', { exact: true }).click();
  const dock = page.getByLabel('Design properties', { exact: true }); await expect(dock).toBeVisible();
  const toggle = page.getByLabel('Canvas view controls', { exact: true }).getByRole('button', { name: 'Properties', exact: true });
  await toggle.focus(); await page.keyboard.press('Space'); await expect(dock).toHaveCount(0);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Space'); await expect(dock).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Properties', exact: true })).toBeFocused();
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});
