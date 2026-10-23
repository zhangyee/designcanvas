import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runtimeToken } from '../../server/src/runtime.js';
import { test, expect, core, confirmedBrief, ids } from './fixture.js';
import { board } from '../test/editing-fixture.js';
import type { AnnotationSurface } from '../src/annotations/surface.js';

async function openTask(page: import('@playwright/test').Page, design: { origin: string; project: core.ProjectContext; taskId: string }) {
  const response = await fetch(`${design.origin}/internal/open`, { method: 'POST', headers: { authorization: `Bearer ${await runtimeToken(design.project)}`, 'content-type': 'application/json' }, body: JSON.stringify({ taskId: design.taskId }) });
  expect(response.status).toBe(200); await page.goto((await response.json() as { url: string }).url);
}

test('unconfirmed empty design has one centered review action that reads the real brief without confirming or generating', async ({ page, design }) => {
  const task = await core.readTask(design.project, design.taskId);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'variant.delete', variantId: task.variants[0]!.id }, { type: 'brief.set', brief: { ...confirmedBrief, confirmed: false, goal: 'Review this actual goal', preserve: ['Keep the actual navigation'], missingAssets: [{ purpose: 'Synthetic cover image', handling: 'pending' }], contentAssumptions: ['Unconfirmed synthetic copy'] } }] });
  const before = await readFile(join(core.openTask(design.project, design.taskId).root, 'task.json'), 'utf8');
  await openTask(page, design);
  const review = page.getByRole('button', { name: 'Review brief', exact: true }); await expect(review).toHaveCount(1);
  const box = (await review.boundingBox())!; expect(box.y).toBeGreaterThan(200);
  await review.click(); const dialog = page.getByRole('dialog', { name: 'Design brief', exact: true });
  await expect(dialog).toContainText('Review this actual goal'); await expect(dialog).toContainText('Awaiting confirmation');
  await expect(dialog).toContainText('Keep the actual navigation'); await expect(dialog).toContainText('Synthetic cover image'); await expect(dialog).toContainText('pending');
  await page.getByRole('button', { name: 'Close brief', exact: true }).click();
  await page.getByRole('button', { name: 'Properties', exact: true }).click();
  await page.getByText('Artboard actions', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'New artboard', exact: true })).toBeDisabled();
  await expect(page.locator('[data-dc-artboard]')).toHaveCount(0);
  expect(await readFile(join(core.openTask(design.project, design.taskId).root, 'task.json'), 'utf8')).toBe(before);
});

test('brief notes use reference tokens, update after a real transaction, and disappear when assumptions are cleared', async ({ page, design }) => {
  await page.addInitScript(() => { const host = window as unknown as { designCanvasAnnotations: unknown; annotationSurface?: unknown }; host.designCanvasAnnotations = { registerSurface(surface: unknown) { host.annotationSurface = surface; return () => {}; } }; });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'brief.set', brief: { ...confirmedBrief, contentAssumptions: ['Synthetic copy for comparison'] } }] });
  await design.open({ properties: false, view: 'initial' }); const note = page.getByRole('note', { name: 'Brief assumption 1' });
  await expect(note).toContainText('Synthetic copy for comparison'); await expect(note).toHaveCSS('background-color', 'rgb(254, 244, 168)');
  await expect(note).toHaveCSS('color', 'rgb(90, 74, 42)'); await expect(note).toHaveCSS('font-size', '14px'); await expect(note).toHaveCSS('line-height', '19.6px');
  const zoom = page.getByRole('spinbutton', { name: 'Canvas zoom percent', exact: true });
  await zoom.fill('34'); await zoom.press('Enter'); const at34 = (await note.boundingBox())!.width; expect(at34).toBeLessThan(70);
  await zoom.fill('90'); await zoom.press('Enter'); const at90 = (await note.boundingBox())!.width;
  expect(at90 / at34).toBeCloseTo(90 / 34, 2);
  await page.getByRole('button', { name: 'Fit all', exact: true }).click();
  expect(await page.frameLocator('.gjs-frame').getByText('Synthetic copy for comparison').count()).toBe(0);
  const noteBox = (await note.boundingBox())!;
  expect(await page.evaluate(point => (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface.resolvePoint(point.x, point.y), { x: noteBox.x + 30, y: noteBox.y + 30 })).toBeUndefined();
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 2, operations: [{ type: 'brief.set', brief: { ...confirmedBrief, contentAssumptions: ['Revised brief assumption'] } }] });
  await expect(note).toContainText('Revised brief assumption');
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 3, operations: [{ type: 'brief.set', brief: confirmedBrief }] });
  await expect(page.getByRole('note')).toHaveCount(0); expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(4);
});

test('first populated overview fits mixed boards and chrome once, then preserves the chosen view on refresh', async ({ page, design }) => {
  await page.setViewportSize({ width: 1097, height: 850 }); const task = await core.readTask(design.project, design.taskId);
  const third = { ...board(), width: 520, height: 720, name: 'Third synthetic board' };
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.create', variantId: task.variants[0]!.id, artboard: third }, { type: 'brief.set', brief: { ...confirmedBrief, contentAssumptions: ['Local synthetic content only'] } }] });
  await design.open({ properties: false, view: 'initial' });
  for (const card of await page.locator('.dc-card').all()) { const box = (await card.boundingBox())!; expect(box.x).toBeGreaterThanOrEqual(16); expect(box.x + box.width).toBeLessThanOrEqual(1081); expect(box.y).toBeGreaterThan(150); expect(box.y + box.height).toBeLessThan(835); }
  const title = (await page.locator('.dc-sectionhead').boundingBox())!; const capsule = (await page.locator('.studio-title-capsule').boundingBox())!;
  expect(title.y).toBeGreaterThan(capsule.y + capsule.height + 20);
  const note = (await page.getByRole('note').boundingBox())!; expect(note.x + note.width).toBeLessThan(1097); expect(note.y).toBeGreaterThan(100);
  const zoom = page.getByRole('spinbutton', { name: 'Canvas zoom percent', exact: true }); await zoom.fill('34'); await zoom.press('Enter');
  await page.screenshot({ path: '.superpowers/sdd/2026-10-23-studio-reference-ui/task-3-dark-34.png' });
  const before = await page.locator('.canvas-world').getAttribute('style');
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 2, operations: [{ type: 'brief.set', brief: { ...confirmedBrief, contentAssumptions: ['Updated without moving view'] } }] });
  await expect(page.getByRole('note')).toContainText('Updated without moving view'); await expect(page.locator('.canvas-world')).toHaveAttribute('style', before!);
});

test('focused arrow shortcuts leave a native selector alone and clean content remains editable with correct annotation mapping', async ({ page, design }) => {
  await page.setViewportSize({ width: 1097, height: 850 });
  await page.addInitScript(() => { const host = window as unknown as { designCanvasAnnotations: unknown; annotationSurface?: unknown }; host.designCanvasAnnotations = { registerSurface(surface: unknown) { host.annotationSurface = surface; return () => {}; } }; });
  await design.open({ properties: false, view: 'initial' }); await page.locator('.canvas-artboard').first().hover(); await page.getByRole('button', { name: 'Focus Page', exact: true }).click();
  const theme = page.getByLabel('Canvas theme', { exact: true }); await theme.focus(); await theme.press('ArrowRight');
  await expect(page.locator('.canvas-artboard').first().locator('.gjs-editor')).toHaveCount(1);
  await theme.selectOption('light'); const zoom = page.getByRole('spinbutton', { name: 'Canvas zoom percent', exact: true }); await zoom.fill('90'); await zoom.press('Enter');
  await expect(page.locator('.canvas-viewport')).toHaveCSS('background-color', 'rgb(237, 237, 235)');
  const focusedCard = (await page.locator('.dc-focused .dc-card').boundingBox())!;
  expect(focusedCard.x).toBeGreaterThanOrEqual(16); expect(focusedCard.x + focusedCard.width).toBeLessThanOrEqual(781);
  await page.screenshot({ path: '.superpowers/sdd/2026-10-23-studio-reference-ui/task-3-light-90.png' });
  const frame = page.frameLocator('.gjs-frame'); const layer = frame.locator(`[data-dc-id="${ids[0]}"]`);
  await expect(layer).toHaveCSS('outline-style', 'none');
  await page.locator('.canvas-viewport').dispatchEvent('wheel', { deltaX: 20, deltaY: 30 });
  const iframe = (await page.locator('.gjs-frame').boundingBox())!; const bounds = (await layer.boundingBox())!;
  const hit = await page.evaluate(point => (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface.resolvePoint(point.x, point.y), { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 });
  expect(hit?.metadata.node).toBe(ids[0]); expect(hit?.metadata.artboard).toBe(design.artboard.id); expect(iframe.width).toBeCloseTo(720, 0);
  await layer.click(); await expect(page.getByLabel('Text content', { exact: true })).toBeVisible();
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});

test('future-schema Versions exposes disabled mutations and leaves all canonical bytes unchanged', async ({ page, design }) => {
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'snapshot.create', snapshotId: crypto.randomUUID(), name: 'Read-only fixture' }] });
  const path = join(core.openTask(design.project, design.taskId).root, 'task.json'); const future = JSON.stringify({ ...await core.readTask(design.project, design.taskId), schemaVersion: 2, future: 'opaque' }); await writeFile(path, future);
  await openTask(page, design); await expect(page.getByRole('alert')).toContainText(/read-only/i);
  await page.getByRole('button', { name: 'Task menu', exact: true }).click(); await page.getByRole('button', { name: 'Versions', exact: true }).click();
  await expect(page.getByRole('button', { name: 'New variant', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: /^Delete Variant/ }).first()).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Restore Read-only fixture', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Pin Read-only fixture', exact: true })).toBeDisabled();
  await page.getByLabel('Snapshot name', { exact: true }).fill('Must not write'); await expect(page.getByRole('button', { name: 'Save snapshot', exact: true })).toBeDisabled();
  expect(await readFile(path, 'utf8')).toBe(future);
});

test('offline state stays readable in the floating capsule', async ({ page, context, design }) => {
  await design.open({ properties: false, view: 'initial' }); await context.setOffline(true);
  const status = page.getByRole('status'); await expect(status).toHaveText('offline');
  await expect(status).toBeVisible(); expect((await status.boundingBox())!.width).toBeGreaterThan(35);
  await context.setOffline(false);
});

test('focus fits the committed dock width, keeps manual zoom through dock toggles and restores the overview after real resize', async ({ page, design }) => {
  await page.setViewportSize({ width: 1097, height: 850 }); await design.open({ properties: false, view: 'initial' });
  const overview = await page.locator('.canvas-world').getAttribute('style');
  await page.locator('.canvas-artboard').first().hover(); await page.getByRole('button', { name: 'Focus Page', exact: true }).click();
  const card = page.locator('.dc-focused .dc-card');
  await expect.poll(async () => { const box = (await card.boundingBox())!; return box.x + box.width; }).toBeLessThanOrEqual(781);
  const zoom = page.getByRole('spinbutton', { name: 'Canvas zoom percent', exact: true }); await zoom.fill('90'); await zoom.press('Enter');
  await page.getByRole('button', { name: 'Close properties', exact: true }).click(); await expect(zoom).toHaveValue('90');
  await expect.poll(async () => { const box = (await card.boundingBox())!; return box.x + box.width / 2; }).toBeCloseTo(548.5, 0);
  await page.getByRole('button', { name: 'Properties', exact: true }).click(); await expect(zoom).toHaveValue('90');
  await expect.poll(async () => { const box = (await card.boundingBox())!; return box.x + box.width; }).toBeLessThanOrEqual(781);
  await page.setViewportSize({ width: 997, height: 760 });
  await expect.poll(async () => { const box = (await card.boundingBox())!; return box.x; }).toBeGreaterThanOrEqual(16);
  await expect.poll(async () => { const box = (await card.boundingBox())!; return box.x + box.width; }).toBeLessThanOrEqual(681);
  await page.setViewportSize({ width: 1097, height: 850 });
  // Leave dock keyboard context before requesting the canvas-level Escape.
  await page.getByRole('button', { name: 'Task menu', exact: true }).focus(); await page.keyboard.press('Escape');
  await expect(page.locator('.canvas-world')).toHaveAttribute('style', overview!); await expect(page.locator('.gjs-editor')).toHaveCount(1);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});

test('real resize fits the latest canonical dimensions without refitting an external edit', async ({ page, design }) => {
  await page.setViewportSize({ width: 1097, height: 850 }); await design.open({ properties: false, view: 'initial' });
  await page.locator('.canvas-artboard').first().hover(); await page.getByRole('button', { name: 'Focus Page', exact: true }).click();
  const zoom = page.getByRole('spinbutton', { name: 'Canvas zoom percent', exact: true }); await zoom.fill('90'); await zoom.press('Enter');
  const before = await page.locator('.canvas-world').getAttribute('style');
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: { ...design.artboard, width: 1000 } }] });
  await expect(page.getByLabel('Artboard width', { exact: true })).toHaveValue('1000'); await expect(page.locator('.canvas-world')).toHaveAttribute('style', before!);
  await page.setViewportSize({ width: 997, height: 760 }); const card = page.locator('.dc-focused .dc-card');
  await expect.poll(async () => { const box = (await card.boundingBox())!; return box.x; }).toBeGreaterThanOrEqual(16);
  await expect.poll(async () => { const box = (await card.boundingBox())!; return box.x + box.width; }).toBeLessThanOrEqual(681);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2); await expect(page.locator('.gjs-editor')).toHaveCount(1);
});

for (const kind of ['tall stack', 'long wrapped text'] as const) test(`initial overview and Fit all include every actual note bound for ${kind}`, async ({ page, design }) => {
  await page.setViewportSize({ width: 1097, height: 850 });
  const assumptions = kind === 'tall stack' ? Array.from({ length: 20 }, (_, index) => `Assumption ${index + 1}`) : [0, 1].map(index => `Wrapped assumption ${index + 1}: ${'Local editorial copy with deliberately long wrapping content. '.repeat(30)}`);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'brief.set', brief: { ...confirmedBrief, contentAssumptions: assumptions } }] });
  await design.open({ properties: false, view: 'initial' });
  const notes = page.getByRole('note'); await expect(notes).toHaveCount(assumptions.length);
  expect(await page.locator('.dc-brief-notes').evaluate(element => element.scrollHeight)).toBeGreaterThan(600);
  const visibleScene = async () => {
    for (const item of [...await page.locator('.dc-card').all(), ...await notes.all()]) {
      const box = (await item.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(16); expect(box.x + box.width).toBeLessThanOrEqual(1081);
      expect(box.y).toBeGreaterThan(100); expect(box.y + box.height).toBeLessThanOrEqual(834);
    }
  };
  await visibleScene();
  const zoom = page.getByRole('spinbutton', { name: 'Canvas zoom percent', exact: true }); await zoom.fill('90'); await zoom.press('Enter');
  await page.getByRole('button', { name: 'Fit all', exact: true }).click(); await visibleScene();
  const before = await page.locator('.canvas-world').getAttribute('style');
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 2, operations: [{ type: 'brief.set', brief: { ...confirmedBrief, contentAssumptions: [...assumptions, 'A later assumption must not refit the chosen view.'] } }] });
  await expect(notes).toHaveCount(assumptions.length + 1); await expect(page.locator('.canvas-world')).toHaveAttribute('style', before!);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(3);
});


for (const method of ['Close', 'Escape'] as const) test(`brief modal contains keyboard focus and restores its invoker after ${method}`, async ({ page, design }) => {
  const task = await core.readTask(design.project, design.taskId);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'variant.delete', variantId: task.variants[0]!.id }, { type: 'brief.set', brief: { ...confirmedBrief, confirmed: false } }] });
  const path = join(core.openTask(design.project, design.taskId).root, 'task.json'); const before = await readFile(path, 'utf8');
  await openTask(page, design);
  const review = page.getByRole('button', { name: 'Review brief', exact: true }); await review.click();
  const close = page.getByRole('button', { name: 'Close brief', exact: true }); await expect(close).toBeFocused();
  await page.keyboard.press('Tab'); await expect.soft(close).toBeFocused();
  await page.keyboard.press('Shift+Tab'); await expect.soft(close).toBeFocused();
  if (method === 'Close') await close.click(); else await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Design brief', exact: true })).toHaveCount(0);
  await expect(review).toBeFocused();
  expect(await readFile(path, 'utf8')).toBe(before);
});
