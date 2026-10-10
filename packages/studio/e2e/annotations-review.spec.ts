import { test, expect, core } from './fixture.js';
import type { AnnotationSurface } from '../src/annotations/surface.js';
import type { Page } from '@playwright/test';

async function installShim(page: Page) {
  await page.addInitScript(() => {
    const host = window as unknown as { designCanvasAnnotations: unknown; annotationSurface?: unknown };
    host.designCanvasAnnotations = { registerSurface(surface: unknown) { host.annotationSurface = surface; return () => { delete host.annotationSurface; }; } };
  });
}

test('annotations reject an old visible projection while its replacement is loading', async ({ page, design }) => {
  await installShim(page);
  const manifest = await core.readTask(design.project, design.taskId); const ref = manifest.variants[0]!.artboards[1]!;
  const artboard = core.ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await core.getObject(core.openTask(design.project, design.taskId), ref.object)).toString()));
  artboard.projectData.dcCanvas = { x: 180, y: 100 };
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard }, { type: 'artboard.replace', artboard: { ...design.artboard, width: 120 } }] });
  await design.open();
  const frame = page.locator('iframe[title="Preview: Second"]');
  await expect(frame.contentFrame().locator('body')).toHaveAttribute('data-dc-task-revision', '2');
  let release = () => {}; let requested = () => {};
  const requestedPromise = new Promise<void>(resolve => { requested = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/artboards/${ref.id}/projection?revision=3`, async route => { requested(); await gate; await route.continue(); });
  try {
    const updated = { ...structuredClone(artboard), width: 400, height: 300, name: 'Updated second' };
    (updated.projectData.pages as { component: { components: { components: { content: string }[] }[] } }[])[0]!.component.components[0]!.components[0]!.content = 'Changed label';
    await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 2, operations: [{ type: 'artboard.replace', artboard: updated }] });
    await requestedPromise;
    await expect(page.locator('footer')).toContainText('revision 3');
    const delayed = page.locator('iframe[title="Preview: Updated second"]');
    await expect(delayed.contentFrame().locator('body')).toHaveAttribute('data-dc-task-revision', '2');
    await expect(delayed.contentFrame().getByText('Layer 1', { exact: true })).toBeVisible();
    const bounds = (await delayed.boundingBox())!;
    const result = await page.evaluate(({ bounds, id }) => {
      const surface = (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface;
      return { point: surface.resolvePoint(bounds.x + 90, bounds.y + 20), region: surface.resolveRegion({ x: bounds.x + 80, y: bounds.y + 10, width: 20, height: 20 }), artboard: surface.resolveArtboard(id) };
    }, { bounds, id: ref.id });
    expect(result).toEqual({ point: undefined, region: undefined, artboard: undefined });
    release();
    await expect(delayed.contentFrame().locator('body')).toHaveAttribute('data-dc-task-revision', '3');
    await expect(delayed.contentFrame().getByText('Changed label', { exact: true })).toBeVisible();
    const fresh = await page.evaluate(id => (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface.resolveArtboard(id), ref.id);
    expect(fresh?.metadata).toMatchObject({ revision: 3, label: 'Updated second', artboard: ref.id });
  } finally { release(); }
});

test('annotations ignore sidebar-hidden regions and clip partially visible regions to the canvas viewport', async ({ page, design }) => {
  await installShim(page); await design.open();
  const canvas = page.locator('.canvas-viewport');
  await canvas.dispatchEvent('wheel', { deltaX: 200, deltaY: 0 });
  await expect.poll(async () => (await page.locator('.gjs-frame').boundingBox())!.x).toBeLessThan(100);
  const bounds = (await page.locator('.gjs-frame').boundingBox())!; const viewport = (await canvas.boundingBox())!;
  const result = await page.evaluate(({ bounds, viewport }) => {
    const surface = (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface;
    return {
      hiddenPoint: surface.resolvePoint(viewport.x - 30, bounds.y + 120),
      hiddenRegion: surface.resolveRegion({ x: viewport.x - 40, y: bounds.y + 110, width: 20, height: 20 }),
      partial: surface.resolveRegion({ x: viewport.x - 20, y: bounds.y + 120, width: 60, height: 20 }),
    };
  }, { bounds, viewport });
  expect(result.hiddenPoint).toBeUndefined(); expect(result.hiddenRegion).toBeUndefined();
  expect(result.partial?.metadata.artboard).toBe(design.artboard.id);
  expect(result.partial?.region).toEqual({ x: 176, y: 120, width: 40, height: 20 });
});

test('annotations resolve only the top visible artboard in an overlap', async ({ page, design }) => {
  await installShim(page);
  const manifest = await core.readTask(design.project, design.taskId); const ref = manifest.variants[0]!.artboards[1]!;
  const artboard = core.ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await core.getObject(core.openTask(design.project, design.taskId), ref.object)).toString()));
  artboard.projectData.dcCanvas = { x: 0, y: 0 };
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard }] });
  await design.open(); await page.getByRole('button', { name: /^Second #/ }).click();
  const bounds = (await page.locator('.gjs-frame').boundingBox())!;
  const result = await page.evaluate(bounds => {
    const surface = (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface;
    return { point: surface.resolvePoint(bounds.x + 120, bounds.y + 120), region: surface.resolveRegion({ x: bounds.x + 110, y: bounds.y + 110, width: 20, height: 20 }) };
  }, bounds);
  expect(result.point?.metadata.artboard).toBe(artboard.id);
  expect(result.region?.metadata.artboard).toBe(artboard.id);
  expect(result.region?.region).toEqual({ x: 110, y: 110, width: 20, height: 20 });
});
