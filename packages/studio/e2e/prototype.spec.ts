import { test, expect, ids, core } from './fixture.js';

test('prototype edits select and preview navigates with back and restart; snapshots restore forward', async ({ page, design }) => {
  await design.open();
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  await page.getByLabel('Navigate to artboard').selectOption({ label: 'Second' });
  await expect(page.getByRole('status')).toHaveText('saved');
  const before = await core.readTask(design.project, design.taskId);
  expect(before.taskRevision).toBe(2);
  await page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`).click();
  await expect(page.getByLabel('Editor: Page', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Preview prototype', exact: true }).click();
  await page.getByRole('button', { name: 'Play on canvas', exact: true }).click();
  await page.frameLocator('iframe[title="Prototype: Page"]').locator(`[data-dc-id="${ids[0]}"]`).click();
  await expect(page.locator('iframe[title="Prototype: Second"]')).toBeVisible();
  await page.getByRole('button', { name: 'Back', exact: true }).click();
  await expect(page.locator('iframe[title="Prototype: Page"]')).toBeVisible();
  await page.frameLocator('iframe[title="Prototype: Page"]').locator(`[data-dc-id="${ids[0]}"]`).click();
  await page.getByRole('button', { name: 'Restart', exact: true }).click();
  await expect(page.locator('iframe[title="Prototype: Page"]')).toBeVisible();
  await expect(page.locator('iframe[title="Prototype: Page"]')).toHaveAttribute('sandbox', 'allow-same-origin');
  await page.getByRole('button', { name: 'Close preview', exact: true }).click();
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
  await page.getByRole('button', { name: 'Task menu', exact: true }).click(); await page.getByRole('button', { name: 'Versions', exact: true }).click();
  await page.getByLabel('Snapshot name').fill('Linked design');
  await page.getByRole('button', { name: 'Save snapshot', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('saved');
  await page.getByLabel('Navigate to artboard').selectOption('');
  await expect(page.getByRole('status')).toHaveText('saved');
  await page.getByRole('button', { name: 'Task menu', exact: true }).click(); await page.getByRole('button', { name: 'Versions', exact: true }).click();
  await page.getByRole('button', { name: 'Restore Linked design', exact: true }).click();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(5);
  await expect(page.getByLabel('Navigate to artboard')).not.toHaveValue('');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});

test('prototype variants are explicitly created and never reuse numbers on deletion', async ({ page, design }) => {
  await design.open();
  await page.getByRole('button', { name: 'Task menu', exact: true }).click(); await page.getByRole('button', { name: 'Versions', exact: true }).click();
  await page.getByRole('button', { name: 'New variant', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Delete Variant #2', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Delete Variant #2', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('saved');
  await page.getByRole('button', { name: 'New variant', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Delete Variant #3', exact: true })).toBeVisible();
  expect((await core.readTask(design.project, design.taskId)).variants.map(variant => variant.number)).toEqual([1, 3]);
  await page.getByRole('button', { name: 'Use Variant #3', exact: true }).click();
  await page.getByRole('button', { name: 'New artboard', exact: true }).click();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).variants[1]!.artboards.length).toBe(1);
});

test('prototype annotation shim registers one shell surface and resolves element region and artboard with minimal metadata', async ({ page, design }) => {
  await page.addInitScript(() => {
    const host = window as unknown as { designCanvasAnnotations: unknown; annotationSurfaces: unknown[] };
    host.annotationSurfaces = [];
    host.designCanvasAnnotations = { registerSurface(surface: unknown) { host.annotationSurfaces.push(surface); return () => { host.annotationSurfaces = host.annotationSurfaces.filter(item => item !== surface); }; } };
  });
  await design.open();
  const node = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`); await expect(node).toBeVisible();
  const bounds = (await node.boundingBox())!;
  const result = await page.evaluate(({ bounds, artboard }) => {
    const surfaces = (window as unknown as { annotationSurfaces: { resolvePoint(x: number, y: number): unknown; resolveRegion(rect: unknown): unknown; resolveArtboard(id: string): unknown }[] }).annotationSurfaces;
    return { count: surfaces.length, point: surfaces[0]!.resolvePoint(bounds.x + 10, bounds.y + 10), region: surfaces[0]!.resolveRegion({ x: bounds.x, y: bounds.y, width: 50, height: 20 }), board: surfaces[0]!.resolveArtboard(artboard) };
  }, { bounds, artboard: design.artboard.id });
  const manifest = await core.readTask(design.project, design.taskId);
  const metadata = { project: design.project.projectHash, task: design.taskId, variant: manifest.variants[0]!.id, artboard: design.artboard.id, revision: 1 };
  expect(result.count).toBe(1);
  expect(result.point).toEqual({ metadata: { ...metadata, node: ids[0], label: 'Layer 1' } });
  expect(result.region).toMatchObject({ metadata: { ...metadata, label: 'Page' }, region: { x: 0, width: 50, height: 20 } });
  expect((result.region as { region: { y: number } }).region.y).toBeCloseTo(0, 1);
  expect(result.board).toEqual({ metadata: { ...metadata, label: 'Page' } });
  await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
  const scaled = (await node.boundingBox())!;
  const region = await page.evaluate(bounds => (window as unknown as { annotationSurfaces: { resolveRegion(rect: unknown): unknown }[] }).annotationSurfaces[0]!.resolveRegion({ x: bounds.x, y: bounds.y, width: bounds.width / 2, height: bounds.height / 2 }), scaled);
  const logical = (region as { region: { x: number; y: number; width: number; height: number } }).region;
  expect(logical.x).toBeCloseTo(0, 1); expect(logical.y).toBeCloseTo(0, 1);
  expect(logical.width).toBeCloseTo(50, 1); expect(logical.height).toBeCloseTo(20, 1);
});

test('prototype preview keeps form fields static and never executes scripts or remote navigation', async ({ page, design }) => {
  const artboard = structuredClone(design.artboard); const field = crypto.randomUUID();
  artboard.nodes.push({ id: field, locked: false, hidden: false });
  (artboard.projectData.pages as { component: { components: unknown[] } }[])[0]!.component.components.push({ tagName: 'input', attributes: { 'data-dc-id': field, value: 'Static value', onfocus: 'window.top.location="https://example.invalid/escape"' } }, { tagName: 'script', content: 'fetch("https://example.invalid/leak")' });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard }] });
  const remote: string[] = []; page.on('request', request => { if (request.url().startsWith('https://example.invalid')) remote.push(request.url()); });
  await design.open(); const url = page.url();
  await page.getByRole('button', { name: 'Preview prototype', exact: true }).click();
  await page.getByRole('button', { name: 'Play on canvas', exact: true }).click();
  const frame = page.frameLocator('iframe[title="Prototype: Page"]');
  const input = frame.locator(`[data-dc-id="${field}"]`); await input.click(); await input.press('End'); await input.press('A');
  await expect(input).toHaveValue('Static value');
  await expect(frame.locator('script, form')).toHaveCount(0); expect(remote).toEqual([]); expect(page.url()).toBe(url);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});

test('prototype deletion reports inbound links and requires explicit resolution', async ({ page, design }) => {
  await design.open(); await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  await page.getByLabel('Navigate to artboard').selectOption({ label: 'Second' });
  await expect(page.getByRole('status')).toHaveText('saved');
  await page.getByRole('button', { name: /^Second #/ }).click();
  await page.getByRole('button', { name: 'Delete artboard', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('ARTBOARD_HAS_INBOUND_LINKS');
  await expect(page.getByRole('alert')).toContainText(design.artboard.id);
  await expect(page.getByRole('alert')).toContainText(ids[0]!);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
  await page.getByRole('button', { name: /^Page #/ }).click();
  await page.getByRole('button', { name: `Remove link ${ids[0]}`, exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('saved');
  await page.getByRole('button', { name: /^Second #/ }).click();
  await page.getByRole('button', { name: 'Delete artboard', exact: true }).click();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).variants[0]!.artboards.length).toBe(1);
});
