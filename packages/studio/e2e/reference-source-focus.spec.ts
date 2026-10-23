import { test, expect, core, ids } from './fixture.js';
import { board } from '../test/editing-fixture.js';
import type { AnnotationSurface } from '../src/annotations/surface.js';
const revision = async (design: { project: core.ProjectContext; taskId: string }) => (await core.readTask(design.project, design.taskId)).taskRevision;
async function annotations(page: import('@playwright/test').Page) {
  await page.addInitScript(() => { const host = window as unknown as { annotationSurface?: unknown; registrations: number; maximum: number; designCanvasAnnotations: unknown }; host.registrations = 0; host.maximum = 0; host.designCanvasAnnotations = { registerSurface(surface: unknown) { host.annotationSurface = surface; host.maximum = Math.max(host.maximum, ++host.registrations); return () => { host.registrations--; delete host.annotationSurface; }; } }; });
}
async function openFocus(page: import('@playwright/test').Page) { const button = page.getByRole('button', { name: 'Focus Page', exact: true }); await button.focus(); await button.click(); return page.getByRole('dialog', { name: 'Artboard focus preview', exact: true }); }
test('source modal preserves editor document, selection, overview and dock while passive peers navigate without writes', async ({ page, design }) => {
  await page.setViewportSize({ width: 1097, height: 850 }); await annotations(page); await design.open();
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click(); await page.getByRole('tab', { name: 'Code', exact: true }).click();
  await page.locator('.gjs-frame').evaluate(frame => { const host = window as unknown as { editorFrame: Element; editorDocument: Document | null }; host.editorFrame = frame; host.editorDocument = (frame as HTMLIFrameElement).contentDocument; });
  const before = await page.locator('.canvas-world').getAttribute('style'); const dialog = await openFocus(page);
  await expect(dialog).toBeVisible(); expect(await dialog.evaluate(el => el.parentElement === document.body)).toBe(true);
  await expect(dialog).toHaveCSS('backdrop-filter', 'blur(14px)'); await expect(dialog).toHaveCSS('background-color', 'rgba(24, 20, 16, 0.6)'); await expect(dialog).toHaveCSS('z-index', '100');
  await expect(page.locator('.studio-shell')).toHaveAttribute('inert', ''); await expect(page.getByRole('button', { name: 'Close focus preview' })).toBeFocused();
  await expect(page.locator('.gjs-editor')).toHaveCount(1); await expect(dialog.locator('iframe')).toHaveAttribute('sandbox', 'allow-same-origin'); await expect(dialog.locator('iframe')).toHaveAttribute('tabindex', '-1'); await expect(dialog.locator('iframe')).toHaveCSS('pointer-events', 'none');
  await expect.poll(async () => dialog.locator('iframe').evaluate(el => (el as HTMLIFrameElement).contentDocument?.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content'))).toContain("script-src 'none'");
  const card = (await dialog.locator('.dc-focus-card').boundingBox())!; expect(card.width).toBeCloseTo(800 * Math.min(897 / 800, 590 / 600, 2), 1); await expect(dialog.locator('.dc-focus-card')).toHaveCSS('border-radius', '2px');
  await page.keyboard.press('ArrowRight'); await expect(dialog.locator('iframe')).toHaveAttribute('title', 'Focus preview: Second');
  await page.getByRole('button', { name: 'Next artboard' }).focus(); await page.keyboard.press('ArrowLeft'); await expect(dialog.locator('iframe')).toHaveAttribute('title', 'Focus preview: Page');
  await page.mouse.move(400, 400); await page.mouse.wheel(20, 80); await expect(page.locator('.canvas-world')).toHaveAttribute('style', before!);
  for (let i = 0; i < 10; i++) { await page.keyboard.press('Tab'); expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true); }
  await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0); await expect(page.locator('.studio-shell')).not.toHaveAttribute('inert', '');
  await expect(page.getByRole('button', { name: 'Focus Page', exact: true })).toBeFocused(); await expect(page.getByRole('tab', { name: 'Code', exact: true })).toHaveAttribute('aria-selected', 'true');
  expect(await page.locator('.gjs-frame').evaluate(frame => { const host = window as unknown as { editorFrame: Element; editorDocument: Document }; return frame === host.editorFrame && (frame as HTMLIFrameElement).contentDocument === host.editorDocument; })).toBe(true);
  await page.getByRole('tab', { name: 'Properties', exact: true }).click(); await expect(page.getByRole('button', { name: 'Layer 1', exact: true })).toHaveAttribute('aria-pressed', 'true'); await expect(page.locator('.canvas-world')).toHaveAttribute('style', before!); expect(await revision(design)).toBe(1);
});
test('visible focus annotations have current provenance; chrome is excluded and closing restores a single shell surface', async ({ page, design }) => {
  await annotations(page); await design.open({ properties: false, view: 'initial' }); const dialog = await openFocus(page);
  await expect(dialog).toBeVisible(); const frame = dialog.locator('iframe'); await expect(frame.contentFrame().locator(`[data-dc-id="${ids[0]}"]`)).toBeVisible();
  const box = (await frame.contentFrame().locator(`[data-dc-id="${ids[0]}"]`).boundingBox())!;
  const hits = await page.evaluate(box => { const surface = (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface; return { root: surface.element.className, point: surface.resolvePoint(box.x + 10, box.y + 10), region: surface.resolveRegion({ x: box.x + 2, y: box.y + 2, width: 20, height: 10 }), backdrop: surface.resolvePoint(5, 200), chrome: surface.resolveRegion({ x: 20, y: 20, width: 100, height: 10 }) }; }, box);
  expect(hits.root).toBe('dc-focus-overlay'); expect(hits.point?.metadata).toMatchObject({ artboard: design.artboard.id, node: ids[0], revision: 1 }); expect(hits.region?.metadata.artboard).toBe(design.artboard.id); expect(hits.backdrop).toBeUndefined(); expect(hits.chrome).toBeUndefined();
  await page.screenshot({ path: '.superpowers/sdd/2026-10-23-studio-source-parity/task-3-focus.png' });
  await dialog.click({ position: { x: 5, y: 200 } }); await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => { const host = window as unknown as { annotationSurface: AnnotationSurface; registrations: number; maximum: number }; return [host.annotationSurface.element.classList.contains('studio-shell'), host.registrations, host.maximum]; })).toEqual([true, 1, 1]);
});
test('section dropdown owns arrows and Escape; up down skip empty variants and viewport fit stays current', async ({ page, design }) => {
  const peer = { ...board(), name: 'Other section', width: 640, height: 900 };
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'variant.create', variantId: crypto.randomUUID(), artboards: [] }, { type: 'variant.create', variantId: crypto.randomUUID(), artboards: [peer] }] });
  await design.open({ properties: false, view: 'initial' }); const before = await page.locator('.canvas-world').getAttribute('style'); const dialog = await openFocus(page); await expect(dialog).toBeVisible();
  await page.keyboard.press('ArrowDown'); await expect(dialog.locator('iframe')).toHaveAttribute('title', 'Focus preview: Other section');
  await page.keyboard.press('ArrowUp'); await expect(dialog.locator('iframe')).toHaveAttribute('title', 'Focus preview: Page');
  await page.getByRole('button', { name: 'Focus section' }).click(); const menu = page.getByRole('menu', { name: 'Focus sections' }); await expect(menu.getByRole('menuitem')).toHaveCount(2);
  await page.keyboard.press('ArrowDown'); await expect(dialog.locator('iframe')).toHaveAttribute('title', 'Focus preview: Page'); await page.keyboard.press('Escape'); await expect(menu).toHaveCount(0); await expect(dialog).toBeVisible();
  await page.getByRole('button', { name: 'Focus section' }).click(); await page.getByRole('menuitem', { name: 'Variant #3' }).click(); await expect(dialog.locator('iframe')).toHaveAttribute('title', 'Focus preview: Other section');
  for (const width of [650, 320]) { await page.setViewportSize({ width, height: 600 }); for (const control of await dialog.getByRole('button').all()) { const bounds = (await control.boundingBox())!; expect(bounds.x).toBeGreaterThanOrEqual(0); expect(bounds.x + bounds.width).toBeLessThanOrEqual(width); } }
  await page.screenshot({ path: '.superpowers/sdd/2026-10-23-studio-source-parity/task-3-focus-narrow.png' });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 2, operations: [{ type: 'artboard.delete', artboardId: peer.id }] }); await expect(dialog.locator('iframe')).toHaveAttribute('title', 'Focus preview: Page');
  await page.keyboard.press('Escape'); await expect(page.locator('.canvas-world')).toHaveAttribute('style', before!); expect(await revision(design)).toBe(3);
});
test('loading, stale responses and failed refresh never expose stale annotations; canonical resize reloads the preview', async ({ page, design }) => {
  await annotations(page); await design.open({ properties: false, view: 'initial' });
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/artboards/${design.artboard.id}/projection?*`, async route => { await held; await route.continue(); });
  const dialog = await openFocus(page); await expect(dialog.getByRole('status')).toHaveText('Loading preview…');
  expect(await page.evaluate(id => (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface.resolveArtboard(id), design.artboard.id)).toBeUndefined(); release();
  await expect(dialog.locator('.dc-focus-card')).toBeVisible(); await page.unrouteAll({ behavior: 'wait' });
  await page.route(`**/artboards/${design.artboard.id}/projection?*`, async route => { const response = await route.fetch(); const text = (await response.text()).replace(/data-dc-task-revision="\d+"/g, 'data-dc-task-revision="0"'); await route.fulfill({ response, body: text }); });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: { ...design.artboard, width: 1000 } }] });
  await expect(dialog.getByRole('alert')).toContainText('Preview unavailable'); await expect(dialog.locator('.dc-focus-card')).toBeHidden();
  expect(await page.evaluate(id => (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface.resolveArtboard(id), design.artboard.id)).toBeUndefined();
  await page.unrouteAll({ behavior: 'wait' }); await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowLeft'); await expect(dialog.locator('.dc-focus-card')).toBeVisible();
  await page.setViewportSize({ width: 997, height: 760 }); await expect.poll(async () => (await dialog.locator('.dc-focus-card').boundingBox())!.width).toBeCloseTo(797, 1);
  expect(await page.evaluate(id => (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface.resolveArtboard(id)?.metadata.revision, design.artboard.id)).toBe(2);
  // A canonical fetch failure leaves the previous store snapshot in place. It
  // must still hide and reject the old projection after pending is released.
  await page.route('**/commands', async route => { if (route.request().postDataJSON().command === 'context') await route.fulfill({ status: 503, json: { error: { message: 'Synthetic refresh unavailable' } } }); else await route.continue(); });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 2, operations: [{ type: 'artboard.replace', artboard: { ...design.artboard, width: 1100 } }] });
  await expect(dialog.getByRole('alert')).toContainText('Preview unavailable'); await expect(dialog.locator('.dc-focus-card')).toBeHidden();
  expect(await page.evaluate(id => (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface.resolveArtboard(id), design.artboard.id)).toBeUndefined();
  const box = await dialog.locator('.dc-focus-card-slot').boundingBox();
  expect(await page.evaluate(box => (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface.resolvePoint(box!.x + 10, box!.y + 10), box)).toBeUndefined();
  const failedReconnect = page.waitForResponse(response => response.url().endsWith('/commands') && response.status() === 503);
  await page.evaluate(() => window.dispatchEvent(new Event('online'))); await failedReconnect;
  await expect(dialog.getByRole('alert')).toContainText('Preview unavailable');
  await page.keyboard.press('Escape'); await openFocus(page); await expect(dialog.locator('iframe')).toHaveCount(0);
  expect(await page.evaluate(id => (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface.resolveArtboard(id), design.artboard.id)).toBeUndefined();
  await page.unrouteAll({ behavior: 'wait' });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 3, operations: [{ type: 'artboard.replace', artboard: { ...design.artboard, width: 1200 } }] });
  await expect(dialog.locator('.dc-focus-card')).toBeVisible();
  expect(await page.evaluate(id => (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface.resolveArtboard(id)?.metadata.revision, design.artboard.id)).toBe(4);
  await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0);
  const contextRequests: string[] = []; page.on('request', request => { if (request.url().endsWith('/commands') && request.postDataJSON().command === 'context') contextRequests.push(request.url()); });
  await openFocus(page); await expect(dialog.locator('.dc-focus-card')).toBeVisible();
  expect(await page.evaluate(id => (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface.resolveArtboard(id)?.metadata.revision, design.artboard.id)).toBe(4);
  await page.keyboard.press('ArrowRight'); await expect(dialog.locator('iframe')).toHaveAttribute('title', 'Focus preview: Second'); await page.keyboard.press('ArrowLeft'); await expect(dialog.locator('iframe')).toHaveAttribute('title', 'Focus preview: Page');
  await expect.poll(() => page.evaluate(id => (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface.resolveArtboard(id)?.metadata.revision, design.artboard.id)).toBe(4); expect(contextRequests).toEqual([]);
  await page.evaluate(() => window.dispatchEvent(new Event('offline'))); await expect(page.locator('.studio-status [role=status]')).toHaveText('offline'); await expect(dialog.locator('.dc-focus-card')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online'))); await expect(page.locator('.studio-status [role=status]')).toHaveText('saved'); await expect(dialog.locator('.dc-focus-card')).toBeVisible();
  expect(await page.evaluate(id => (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface.resolveArtboard(id)?.metadata.revision, design.artboard.id)).toBe(4);
  await page.keyboard.press('Escape'); await expect(dialog).toHaveCount(0); expect(await revision(design)).toBe(4);
});
test('preview dots and section changes never fetch an editing context or change quiet overview selection', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' }); const contextRequests: string[] = []; page.on('request', request => { if (request.url().endsWith('/commands') && request.postDataJSON().command === 'context') contextRequests.push(request.url()); });
  const dialog = await openFocus(page); await expect(dialog).toBeVisible(); await expect(dialog.locator('.dc-focus-dots button')).toHaveCount(2); await expect(dialog.locator('.dc-focus-dots button').first()).toHaveCSS('width', '6px');
  await page.getByRole('button', { name: 'Preview artboard 2' }).click(); await expect(dialog.locator('iframe')).toHaveAttribute('title', 'Focus preview: Second'); await expect(dialog.locator('.dc-focus-label')).toContainText('2 / 2');
  await page.keyboard.press('ArrowDown'); await expect(dialog.locator('iframe')).toHaveAttribute('title', 'Focus preview: Second');
  await page.getByRole('button', { name: 'Next artboard' }).click(); await expect(dialog.locator('iframe')).toHaveAttribute('title', 'Focus preview: Page');
  await page.keyboard.press('Escape'); await expect(page.locator('.dc-selection')).toHaveCount(0); await expect(page.locator('.studio-dock')).toHaveCount(0); expect(contextRequests).toEqual([]); expect(await revision(design)).toBe(1);
  await page.keyboard.press('ArrowRight'); await expect(page.locator('.canvas-artboard:has(.gjs-editor)')).toHaveAttribute('data-dc-artboard', design.artboard.id);
});
test('deleting every preview section closes safely and restores reachable overview focus', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' }); const dialog = await openFocus(page); await expect(dialog).toBeVisible();
  const task = await core.readTask(design.project, design.taskId); await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'variant.delete', variantId: task.variants[0]!.id }] });
  await expect(dialog).toHaveCount(0); await expect(page.locator('.studio-shell')).not.toHaveAttribute('inert', ''); await expect(page.getByRole('button', { name: 'Task menu', exact: true })).toBeFocused();
});
test('pending editor commits keep focus entry disabled until canonical refresh completes', async ({ page, design }) => {
  await design.open(); let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/commands', async route => { if (route.request().postDataJSON().command === 'transaction apply') await held; await route.continue(); });
  await page.getByLabel('Artboard width', { exact: true }).fill('900'); await page.getByLabel('Artboard width', { exact: true }).press('Tab');
  const focus = page.getByRole('button', { name: 'Focus Page', exact: true }); await expect(focus).toBeDisabled();
  await page.locator('.dc-labeltext').first().click(); await expect(page.getByRole('dialog', { name: 'Artboard focus preview' })).toHaveCount(0);
  release(); await expect(focus).toBeEnabled(); await focus.click(); await expect(page.getByRole('dialog', { name: 'Artboard focus preview' })).toBeVisible(); expect(await revision(design)).toBe(2);
});
