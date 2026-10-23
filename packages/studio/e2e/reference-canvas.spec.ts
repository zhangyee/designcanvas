import { zoomControl, test, expect, core, ids } from './fixture.js';
import type { AnnotationSurface } from '../src/annotations/surface.js';
import { board } from '../test/editing-fixture.js';

test('reference headers keep screen size, first click activates, and focus restores the mounted editor and viewport', async ({ page, design }) => {
  const task = await core.readTask(design.project, design.taskId); const third = { ...board(), name: 'Third synthetic board' };
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.create', variantId: task.variants[0]!.id, artboard: third }] });
  await page.addInitScript(() => { const host = window as unknown as { designCanvasAnnotations: unknown; annotationSurface?: unknown }; host.designCanvasAnnotations = { registerSurface(surface: unknown) { host.annotationSurface = surface; return () => { delete host.annotationSurface; }; } }; });
  await design.open();
  for (const zoom of [34, 90]) {
    await (await zoomControl(page)).fill(String(zoom));
    await (await zoomControl(page)).press('Enter');
    await page.keyboard.press('Escape');
    await page.screenshot({ path: `.superpowers/sdd/2026-10-23-studio-reference-ui/task-1-canvas-${zoom}.png` });
    for (const header of await page.locator('.dc-header').all()) {
      const headerBox = (await header.boundingBox())!; const card = (await header.locator('..').locator('.dc-card').boundingBox())!;
      expect(headerBox.height).toBeCloseTo(24, 0); expect(headerBox.y + headerBox.height).toBeLessThanOrEqual(card.y);
    }
  }
  await (await zoomControl(page)).fill('34');
  await (await zoomControl(page)).press('Enter');
  const second = page.locator('[data-dc-artboard]').nth(1);
  const projection = second.locator('iframe'); await expect(projection).toHaveAttribute('sandbox', 'allow-same-origin');
  const projectionCsp = await projection.evaluate(el => (el as HTMLIFrameElement).contentDocument?.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content'));
  expect(projectionCsp).toContain("script-src 'none'");
  const passiveBounds = (await projection.boundingBox())!;
  const passiveHit = await page.evaluate(box => (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface.resolvePoint(box.x + 80, box.y + 80), passiveBounds);
  expect(passiveHit?.metadata.artboard).toBe(await second.getAttribute('data-dc-artboard'));
  await second.locator('.dc-card').click({ position: { x: 80, y: 80 } });
  await expect(second.locator('.gjs-editor')).toHaveCount(1); await expect(page.locator('.gjs-editor')).toHaveCount(1);
  const frame = second.locator('.gjs-frame');
  await frame.evaluate(el => el.setAttribute('data-focus-sentinel', 'same-frame'));
  const before = await page.locator('.canvas-world').getAttribute('style');
  await second.hover(); await second.getByRole('button', { name: 'Focus Second', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Exit focus', exact: true })).toBeVisible();
  await expect(page.locator('.gjs-editor')).toHaveCount(1); await expect(frame).toHaveAttribute('data-focus-sentinel', 'same-frame');
  await frame.contentFrame().locator('body').click({ position: { x: 400, y: 300 } });
  await frame.contentFrame().locator('body').press('Escape');
  await expect(page.locator('.canvas-world')).toHaveAttribute('style', before!); await expect(frame).toHaveAttribute('data-focus-sentinel', 'same-frame');
  await second.hover(); await second.getByRole('button', { name: 'Focus Second', exact: true }).click();
  await frame.contentFrame().locator('body').click({ position: { x: 400, y: 300 } });
  await frame.contentFrame().locator('body').press('ArrowRight');
  await expect(page.locator('[data-dc-artboard]').nth(2).locator('.gjs-editor')).toHaveCount(1);
  await expect(page.locator('.gjs-editor')).toHaveCount(1);
  await page.locator('.gjs-frame').contentFrame().locator('body').click({ position: { x: 400, y: 300 } });
  await page.locator('.gjs-frame').contentFrame().locator('body').press('Escape');
  await expect(page.locator('.canvas-world')).toHaveAttribute('style', before!);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});

test('wheel gestures over the active iframe pan and zoom the canvas at the pointer', async ({ page, design }) => {
  await design.open();
  const before = await page.locator('.canvas-world').getAttribute('style');
  const frame = page.locator('.gjs-frame'); const box = (await frame.boundingBox())!;
  await page.mouse.move(box.x + 200, box.y + 150); await page.mouse.wheel(32, 45);
  await expect(page.locator('.canvas-world')).not.toHaveAttribute('style', before!);
  const panned = (await frame.boundingBox())!; expect(panned.x).toBeCloseTo(box.x - 32, 0); expect(panned.y).toBeCloseTo(box.y - 45, 0);
  const pointer = { x: panned.x + 200, y: panned.y + 150 };
  await frame.evaluate((element, point) => (element as HTMLIFrameElement).contentDocument!.body.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -20, clientX: point.x, clientY: point.y })), { x: 200, y: 150 });
  await expect(page.getByRole('button', { name: 'View options', exact: true })).toHaveText('122%');
  const zoomed = (await frame.boundingBox())!; const scale = zoomed.width / panned.width;
  expect(zoomed.x + 200 * scale).toBeCloseTo(pointer.x, 0); expect(zoomed.y + 150 * scale).toBeCloseTo(pointer.y, 0);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});

test('numeric zoom displays its bounded value even when already at a limit', async ({ page, design }) => {
  await design.open(); const zoom = (await zoomControl(page));
  await zoom.fill('800'); await zoom.press('Enter'); await expect(page.getByRole('button', { name: 'View options', exact: true })).toHaveText('800%');
  await zoom.fill('1000'); await zoom.press('Enter'); await expect(page.getByRole('button', { name: 'View options', exact: true })).toHaveText('800%');
  await zoom.fill('1'); await zoom.press('Enter'); await expect(page.getByRole('button', { name: 'View options', exact: true })).toHaveText('10%');
  await zoom.fill('0.5'); await zoom.press('Enter'); await expect(page.getByRole('button', { name: 'View options', exact: true })).toHaveText('10%');
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});


for (const entry of ['Properties tree', 'populated variant'] as const) test(`focused ${entry} navigation aligns the visible editor and Properties without writing`, async ({ page, design }) => {
  const destination = { ...board(), name: 'Destination board', width: 640 };
  const task = await core.readTask(design.project, design.taskId);
  const operations: Parameters<typeof core.applyTransaction>[1]['operations'] = entry === 'Properties tree'
    ? [{ type: 'artboard.create', variantId: task.variants[0]!.id, artboard: destination }]
    : [{ type: 'variant.create', variantId: crypto.randomUUID(), artboards: [destination] }];
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations });
  await design.open({ properties: false, view: 'initial' });
  const overview = await page.locator('.canvas-world').getAttribute('style');
  await page.locator('.canvas-artboard').first().hover(); await page.getByRole('button', { name: 'Focus Page', exact: true }).click();
  if (entry === 'Properties tree') await page.getByRole('button', { name: /^Destination board #/ }).click();
  else {
    await page.getByRole('button', { name: 'Task menu', exact: true }).click();
    await page.getByRole('button', { name: 'Versions', exact: true }).click();
    await page.getByRole('button', { name: 'Use Variant #2', exact: true }).click();
    await page.getByRole('button', { name: 'Close versions', exact: true }).click();
  }
  await expect(page.getByLabel('Artboard name', { exact: true })).toHaveValue('Destination board');
  await expect(page.getByLabel('Artboard width', { exact: true })).toHaveValue('640');
  await expect(page.locator('.dc-focused')).toHaveAttribute('data-dc-artboard', destination.id);
  await expect(page.locator('.dc-focus-controls')).toContainText('Destination board');
  await expect(page.locator('.dc-focused .gjs-editor')).toBeVisible();
  await expect(page.locator('.gjs-editor')).toHaveCount(1);
  await expect(page.frameLocator('.dc-focused .gjs-frame').locator(`[data-dc-id="${ids[0]}"]`)).toBeVisible();
  await page.getByRole('button', { name: 'Exit focus', exact: true }).click();
  await expect(page.locator('.canvas-world')).toHaveAttribute('style', overview!);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});

test('dock tab arrow keys preserve the focused board and selected layer without writing', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' });
  await page.locator('.canvas-artboard').first().hover(); await page.getByRole('button', { name: 'Focus Page', exact: true }).click();
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  // Selection deliberately reveals the dock after its gesture's next paint.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  const properties = page.getByRole('tab', { name: 'Properties', exact: true }); await properties.focus();
  for (const [key, name] of [['ArrowRight', 'Code'], ['ArrowRight', 'Tweaks'], ['ArrowLeft', 'Code'], ['ArrowLeft', 'Properties']] as const) {
    await page.keyboard.press(key);
    await expect(page.getByRole('tab', { name, exact: true })).toBeFocused();
    await expect(page.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.dc-focused')).toHaveAttribute('data-dc-artboard', design.artboard.id);
    await expect(page.locator('.dc-focused .gjs-editor')).toBeVisible();
    await expect(page.locator('.gjs-editor')).toHaveCount(1);
  }
  await expect(page.getByLabel('Text content', { exact: true })).toHaveValue('Layer 1');
  await expect(page.getByRole('button', { name: 'Layer 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});


test('focus navigation ignores arrow keys from floating menu controls', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' });
  await page.locator('.canvas-artboard').first().hover(); await page.getByRole('button', { name: 'Focus Page', exact: true }).click();
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  const menu = page.getByRole('button', { name: 'Task menu', exact: true }); await menu.focus(); await menu.press('ArrowRight');
  await expect(page.locator('.dc-focused')).toHaveAttribute('data-dc-artboard', design.artboard.id);
  await expect(page.getByRole('button', { name: 'Layer 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.dc-focused .gjs-editor')).toBeVisible(); await expect(page.locator('.gjs-editor')).toHaveCount(1);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});


test('Escape closes its dock layer before canvas focus and an unhandled toolbar Escape restores overview', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' }); const overview = await page.locator('.canvas-world').getAttribute('style');
  await page.locator('.canvas-artboard').first().hover(); await page.getByRole('button', { name: 'Focus Page', exact: true }).click();
  await page.getByRole('tab', { name: 'Properties', exact: true }).focus(); await page.keyboard.press('Escape');
  await expect(page.getByRole('complementary', { name: 'Design properties' })).toHaveCount(0);
  await expect(page.locator('.dc-focused')).toHaveAttribute('data-dc-artboard', design.artboard.id);
  await expect(page.getByRole('button', { name: 'Exit focus', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Task menu', exact: true }).focus(); await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Exit focus', exact: true })).toHaveCount(0);
  await expect(page.locator('.canvas-world')).toHaveAttribute('style', overview!);
  await expect(page.locator('.gjs-editor')).toHaveCount(1);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});
