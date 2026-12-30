import { viewOptions, zoomControl, test, expect, core, confirmedBrief } from './fixture.js';
import { board } from '../test/editing-fixture.js';
import type { Page } from '@playwright/test';
const transform = (page: Page) => page.locator('.canvas-world').evaluate(element => { const m = new DOMMatrixReadOnly(getComputedStyle(element).transform); return { x: m.e, y: m.f, zoom: m.a }; });

test('source wheel classification and native gestures preserve the cursor without duplicate wheels', async ({ page, design }) => {
  await design.open({ properties: false }); const viewport = page.locator('.canvas-viewport');
  const before = await transform(page);
  await viewport.dispatchEvent('wheel', { deltaX: 3.5, deltaY: 10.5 });
  await expect.poll(() => transform(page)).toEqual({ ...before, x: before.x - 3.5, y: before.y - 10.5 });
  const point = { x: 240, y: 260 }; const pan = await transform(page);
  await viewport.dispatchEvent('wheel', { deltaX: 0, deltaMode: 1, deltaY: -1, clientX: point.x, clientY: point.y });
  await expect.poll(async () => (await transform(page)).zoom).toBeCloseTo(Math.exp(.18), 5);
  const zoomed = await transform(page);
  expect((point.x - zoomed.x) / zoomed.zoom).toBeCloseTo((point.x - pan.x) / pan.zoom, 3);
  expect((point.y - zoomed.y) / zoomed.zoom).toBeCloseTo((point.y - pan.y) / pan.zoom, 3);
  await viewport.evaluate(element => {
    const gesture = (name: string, scale: number) => { const event = new Event(name, { bubbles: true, cancelable: true }); Object.assign(event, { scale, clientX: 240, clientY: 260 }); element.dispatchEvent(event); };
    gesture('gesturestart', 1); gesture('gesturechange', 1.5);
    element.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -10, clientX: 240, clientY: 260 }));
    gesture('gesturechange', 2); gesture('gestureend', 2);
  });
  await expect.poll(async () => (await transform(page)).zoom).toBeCloseTo(zoomed.zoom * 2, 4);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});

test('view and theme restore for the matching project/task and canonical refresh keeps manual view', async ({ page, design }) => {
  await design.open({ properties: false });
  await (await zoomControl(page)).fill('50'); await (await zoomControl(page)).press('Enter');
  await page.locator('.canvas-viewport').dispatchEvent('wheel', { deltaX: 12.5, deltaY: 15.5 });
  await viewOptions(page);
  await page.getByRole('combobox', { name: 'Canvas theme' }).selectOption('warm');
  const before = await transform(page);
  const task = await core.readTask(design.project, design.taskId);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: task.taskRevision, operations: [{ type: 'task.rename', name: 'Refreshed task' }] });
  await expect(page.locator('.dc-title').first()).toHaveText('Refreshed task');
  expect(await transform(page)).toEqual(before);
  // pagehide flush must preserve even a reload inside the 200ms debounce.
  await page.reload(); await expect(page.locator('.gjs-editor')).toHaveCount(1);
  await expect.poll(() => transform(page)).toEqual(before);
  await expect(page.locator('.dc-canvas')).toHaveAttribute('data-theme', 'warm');
  const keys = await page.evaluate(() => Object.keys(localStorage));
  expect(keys).toContain(`dc-viewport:${design.project.projectHash}:${design.taskId}`);
  const other = await core.createTask(design.project, { name: 'Other task' });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: other.taskId, baseTaskRevision: 0, operations: [{ type: 'brief.set', brief: confirmedBrief }, { type: 'variant.create', variantId: crypto.randomUUID(), artboards: [board()] }] });
  const response = await fetch(`${design.origin}/internal/open`, { method: 'POST', headers: { authorization: `Bearer ${await (await import('../../server/src/runtime.js')).runtimeToken(design.project)}`, 'content-type': 'application/json' }, body: JSON.stringify({ taskId: other.taskId }) });
  await page.goto((await response.json() as { url: string }).url); await expect(page.locator('.gjs-editor')).toHaveCount(1);
  expect(await transform(page)).not.toEqual(before); await expect(page.locator('.dc-canvas')).toHaveAttribute('data-theme', 'dark');
});

test('world SVG grid scales its stroke and nonempty variants occupy separate rows without overwriting explicit homes', async ({ page, design }) => {
  const task = await core.readTask(design.project, design.taskId); const second = board(); const placed = board(); placed.projectData.dcCanvas = { x: -200, y: -100 };
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: task.taskRevision, operations: [{ type: 'variant.create', variantId: crypto.randomUUID(), artboards: [second, placed] }, { type: 'variant.create', variantId: crypto.randomUUID(), artboards: [] }] });
  await design.open({ properties: false, view: 'initial' });
  await expect(page.locator('.dc-sectionhead')).toHaveCount(2);
  const zoom = (await zoomControl(page)); await zoom.fill('50'); await zoom.press('Enter');
  const first = await page.locator('[data-dc-artboard]').first().boundingBox(); const next = await page.locator(`[data-dc-artboard="${second.id}"]`).boundingBox();
  expect(next!.y - first!.y - first!.height).toBeCloseTo(175, 0);
  const grid = page.locator('.canvas-world .dc-world-grid'); await expect(grid).toHaveCount(1);
  const gridStyle = await grid.evaluate(el => ({ image: getComputedStyle(el).backgroundImage, size: getComputedStyle(el).backgroundSize, scale: new DOMMatrixReadOnly(getComputedStyle(el.parentElement!).transform).a, change: getComputedStyle(el.parentElement!).willChange }));
  expect(decodeURIComponent(gridStyle.image)).toContain("stroke-width='1'"); expect(gridStyle.size).toBe('120px 120px'); expect(gridStyle.change).toContain('transform');
  expect(gridStyle.scale).toBeCloseTo(.5);
  const placedStyle = await page.locator(`[data-dc-artboard="${placed.id}"]`).getAttribute('style'); expect(placedStyle).toContain('left: -200px'); expect(placedStyle).toContain('top: -100px');
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});

test('invalid or inaccessible preference storage leaves a usable fitted canvas', async ({ page, design }) => {
  await page.addInitScript(() => { Storage.prototype.getItem = () => { throw new Error('unavailable'); }; Storage.prototype.setItem = () => { throw new Error('unavailable'); }; });
  await design.open({ properties: false, view: 'initial' });
  const value = await transform(page); expect(Number.isFinite(value.x + value.y + value.zoom)).toBe(true);
  await page.locator('.canvas-viewport').dispatchEvent('wheel', { deltaX: 2.5, deltaY: 3.5 });
  await expect.poll(async () => (await transform(page)).x).toBeCloseTo(value.x - 2.5, 4);
  await page.reload(); await expect(page.locator('.gjs-editor')).toHaveCount(1);
});

test('Fit all contains every section and iframe zoom anchors a lower row through inverse-zoom reflow', async ({ page, design }) => {
  await page.setViewportSize({ width: 1097, height: 850 }); const lower = board();
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'variant.create', variantId: crypto.randomUUID(), artboards: [lower] }] });
  await design.open({ properties: false, view: 'initial' });
  const chromeBottom = await page.locator('.studio-title-capsule,.canvas-tools').evaluateAll(elements => Math.max(...elements.map(element => element.getBoundingClientRect().bottom)));
  for (const item of await page.locator('.dc-sectionhead,.dc-card').all()) { const rect = (await item.boundingBox())!; expect(rect.y).toBeGreaterThanOrEqual(chromeBottom + 31); expect(rect.y + rect.height).toBeLessThan(834); }
  await viewOptions(page);
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  for (const item of await page.locator('.dc-sectionhead,.dc-card').all()) { const rect = (await item.boundingBox())!; expect(rect.y).toBeGreaterThanOrEqual(chromeBottom + 31); expect(rect.y + rect.height).toBeLessThan(834); }
  await page.locator(`[data-dc-artboard="${lower.id}"] .dc-card`).click({ position: { x: 50, y: 50 } });
  const frame = page.locator('.gjs-frame'); const before = (await frame.boundingBox())!;
  const old = await transform(page); const local = { x: 100, y: 100 };
  const pointer = { x: before.x + local.x * old.zoom, y: before.y + local.y * old.zoom };
  await frame.evaluate((element, point) => (element as HTMLIFrameElement).contentDocument!.body.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -10.5, clientX: point.x, clientY: point.y })), local);
  await expect.poll(async () => (await transform(page)).zoom).toBeCloseTo(old.zoom * Math.exp(.105), 4);
  const after = (await frame.boundingBox())!; const next = await transform(page);
  expect(after.x + local.x * next.zoom).toBeCloseTo(pointer.x, 0); expect(after.y + local.y * next.zoom).toBeCloseTo(pointer.y, 0);
});

test('task heading commits a trimmed canonical rename once and Escape cancels', async ({ page, design }) => {
  await design.open({ properties: false }); const title = page.getByRole('textbox', { name: 'Task title', exact: true });
  await title.fill('  Renamed from canvas  '); await title.press('Enter');
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).name).toBe('Renamed from canvas');
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
  await title.fill('Cancelled task name'); await title.press('Escape');
  await expect(title).toHaveText('Renamed from canvas'); expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});

test('line-mode notches use the fixed step even with Ctrl, and middle drag and touch pinch remain UI-only', async ({ page, design, context }) => {
  await design.open({ properties: false }); const viewport = page.locator('.canvas-viewport');
  await viewport.dispatchEvent('wheel', { deltaMode: 1, deltaY: -1, ctrlKey: true, clientX: 40, clientY: 850 });
  await expect.poll(async () => (await transform(page)).zoom).toBeCloseTo(Math.exp(.18), 5);
  const before = await transform(page); await page.mouse.move(20, 850); await page.mouse.down({ button: 'middle' }); await page.mouse.move(45, 880); await page.mouse.up({ button: 'middle' });
  const dragged = await transform(page); expect(dragged.x).toBeCloseTo(before.x + 25, 4); expect(dragged.y).toBeCloseTo(before.y + 30, 4);
  const session = await context.newCDPSession(page);
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 20, y: 950, id: 1 }, { x: 100, y: 950, id: 2 }] });
  await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 10, y: 950, id: 1 }, { x: 170, y: 950, id: 2 }] });
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(async () => (await transform(page)).zoom).toBeCloseTo(dragged.zoom * 2, 4);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});

test('native gestures in the active iframe own pinch and suppress the concurrent forwarded wheel', async ({ page, design }) => {
  await design.open({ properties: false }); const frame = page.locator('.gjs-frame'); const before = (await frame.boundingBox())!;
  await frame.evaluate(element => {
    const body = (element as HTMLIFrameElement).contentDocument!.body;
    const gesture = (name: string, scale: number) => { const event = new Event(name, { bubbles: true, cancelable: true }); Object.assign(event, { scale, clientX: 200, clientY: 150 }); body.dispatchEvent(event); };
    gesture('gesturestart', 1); gesture('gesturechange', 1.5);
    body.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -10, clientX: 200, clientY: 150 })); gesture('gestureend', 1.5);
  });
  await expect.poll(async () => (await transform(page)).zoom).toBeCloseTo(1.5, 4);
  const after = (await frame.boundingBox())!; expect(after.x + 300).toBeCloseTo(before.x + 200, 0); expect(after.y + 225).toBeCloseTo(before.y + 150, 0);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});

for (const failure of ['asynchronous transaction', 'begin revision guard', 'pending refresh'] as const) test(`rejected task heading restores the latest canonical name after ${failure}`, async ({ page, design }) => {
  await design.open({ properties: false }); const title = page.getByRole('textbox', { name: 'Task title', exact: true });
  if (failure === 'asynchronous transaction') {
    await page.route('**/commands', async route => {
      const body = route.request().postDataJSON() as { command: string; input: { operations?: Array<{ type: string }> } };
      if (body.command === 'transaction apply' && body.input.operations?.some(operation => operation.type === 'task.rename')) await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: false, error: { code: 'REVISION_CONFLICT', message: 'Synthetic rename rejection' } }) });
      else await route.continue();
    });
    await title.fill('Rejected async title'); await title.press('Enter');
    await expect(page.getByRole('alert')).toContainText('Synthetic rename rejection'); await expect(title).toHaveAttribute('contenteditable', 'true');
    await expect(title).toHaveText('Editing test');
  } else if (failure === 'begin revision guard') {
    await page.route('**/manifest', async route => { const response = await route.fetch(); const manifest = await response.json() as core.TaskReadView; await route.fulfill({ response, json: { ...manifest, taskRevision: manifest.taskRevision + 1 } }); });
    await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'task.rename', name: 'Latest canonical title' }] });
    await expect(title).toHaveText('Latest canonical title'); await expect(title).toHaveAttribute('contenteditable', 'true');
    await title.fill('Rejected guarded title'); await title.press('Enter');
    await expect(page.getByRole('alert')).toContainText('CONTEXT_REFRESHING');
    await expect(title).toHaveText('Latest canonical title');
  } else {
    let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/manifest', async route => { await held; await route.continue(); });
    await title.fill('Rejected pending title');
    await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'brief.set', brief: { ...confirmedBrief, goal: 'Refresh while editing the task title' } }] });
    await expect(title).toHaveAttribute('contenteditable', 'false');
    await title.press('Enter'); release(); await expect(title).toHaveAttribute('contenteditable', 'true');
    await expect(title).toHaveText('Editing test');
  }
  expect((await core.readTask(design.project, design.taskId)).name).toBe(failure === 'begin revision guard' ? 'Latest canonical title' : 'Editing test');
});

for (const size of [{ width: 1097, height: 480 }, { width: 650, height: 420 }]) test(`Fit all uses actual chrome and maximizes the usable area at ${size.width}x${size.height}`, async ({ page, design }) => {
  await page.setViewportSize(size); await design.open({ properties: false, view: 'initial' });
  await viewOptions(page);
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  const scene = await page.locator('.dc-sectionhead,.dc-card').evaluateAll(elements => { const rects = elements.map(element => element.getBoundingClientRect()); return { top: Math.min(...rects.map(rect => rect.top)), bottom: Math.max(...rects.map(rect => rect.bottom)) }; });
  const chromeBottom = await page.locator('.studio-title-capsule,.canvas-tools').evaluateAll(elements => Math.max(...elements.map(element => element.getBoundingClientRect().bottom)));
  expect(scene.top).toBeCloseTo(chromeBottom + 32, 0); expect(scene.bottom).toBeCloseTo(size.height - 32, 0);
  expect(scene.bottom - scene.top).toBeCloseTo(size.height - chromeBottom - 64, 0);
});

test('same-frame document replacement releases only its native gesture owner', async ({ page, design }) => {
  await design.open({ properties: false }); const frame = page.locator('.gjs-frame'); const viewport = page.locator('.canvas-viewport');
  await frame.evaluate(element => { element.setAttribute('data-gesture-frame', 'same'); (element as HTMLIFrameElement).contentDocument!.dispatchEvent(new Event('gesturestart', { bubbles: true, cancelable: true })); });
  const reload = () => frame.evaluate(element => new Promise<void>(resolve => { element.addEventListener('load', () => resolve(), { once: true }); (element as HTMLIFrameElement).contentWindow!.location.reload(); }));
  await reload(); await expect(frame).toHaveAttribute('data-gesture-frame', 'same');
  const before = await transform(page); await viewport.dispatchEvent('wheel', { deltaX: 3.5, deltaY: 10.5 });
  await expect.poll(() => transform(page)).toEqual({ ...before, x: before.x - 3.5, y: before.y - 10.5 });
  await viewport.dispatchEvent('gesturestart'); const parentStart = await transform(page);
  await reload(); await viewport.dispatchEvent('wheel', { deltaX: 4.5, deltaY: 11.5 });
  expect(await transform(page)).toEqual(parentStart);
  await viewport.dispatchEvent('gestureend'); await viewport.dispatchEvent('wheel', { deltaX: 4.5, deltaY: 11.5 });
  await expect.poll(() => transform(page)).toEqual({ ...parentStart, x: parentStart.x - 4.5, y: parentStart.y - 11.5 });
});

test('fast vertical pixel scrolling always pans, even across the old notch threshold', async ({ page, design }) => {
  await design.open({ properties: false });
  const viewport = page.locator('.canvas-viewport');
  const before = await transform(page);
  let y = before.y;
  for (const deltaY of [12, 39, 40, 45, 120, -150, -45]) {
    await viewport.dispatchEvent('wheel', { deltaY, deltaMode: 0, clientX: 32, clientY: 400 });
    y -= deltaY;
    expect(await transform(page)).toEqual({ ...before, y });
  }
  await viewport.dispatchEvent('wheel', { deltaY: -45, metaKey: true, clientX: 32, clientY: 400 });
  await expect.poll(async () => (await transform(page)).zoom).toBeCloseTo(Math.exp(.45), 4);
});
