import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { chooseExportFolder, core, test, expect, taskAction } from './fixture.js';

const screenshots = resolve('docs/superpowers/plans/2026-11-16-canvas-pdf-deliverable');
const folderScreenshots = resolve('docs/superpowers/plans/2026-11-16-export-folder-control');

test('All-five PDF keeps an existing file, cancels Save as without writes, then saves a Unicode name', async ({ page, design }) => {
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'variant.create', variantId: crypto.randomUUID(), artboards: Array.from({ length: 3 }, (_, index) => ({ ...design.artboard, id: crypto.randomUUID(), name: `Synthetic extra ${index + 1}` })) }] });
  const output = join(design.project.root, 'Synthetic export folder with a deliberately long descriptive name'); await mkdir(output); await writeFile(join(output, 'Editing test.pdf'), 'owned existing PDF bytes');
  const requests: Record<string, unknown>[] = [];
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/commands') { const body = request.postDataJSON(); if (body.command === 'export pdf') requests.push(body.input); } });
  await design.open({ properties: false, view: 'initial' }); await (await taskAction(page, 'Export')).click(); await chooseExportFolder(page, output);
  await page.getByLabel('Export format', { exact: true }).selectOption('pdf'); await page.getByLabel('Export scope', { exact: true }).selectOption('all');
  await page.getByRole('button', { name: 'Export PDF', exact: true }).click();
  await expect(page.getByText('Editing test.pdf already exists.', { exact: true })).toHaveCount(1);
  expect(requests).toHaveLength(1); expect(requests[0]!.overwrite).toBe(false); expect(requests[0]!.artboardIds).toHaveLength(5); expect(requests[0]).toMatchObject({ exportName: 'Editing test', includeManifest: false, pdfLayout: 'canvas' });
  expect(await readFile(join(output, 'Editing test.pdf'), 'utf8')).toBe('owned existing PDF bytes');
  const panel = page.locator('.export-panel'); await expect(panel).not.toContainText(/DESTINATION_EXISTS|manifest.json|revision|\/private\/|raster|logical/);
  await mkdir(folderScreenshots, { recursive: true }); await page.screenshot({ path: join(folderScreenshots, 'task1-long-folder-desktop.png') });
  const beforeCancel = await Promise.all((await readdir(output)).map(async name => [name, (await readFile(join(output, name))).toString('base64')]));
  await page.getByRole('button', { name: 'Save as…', exact: true }).click(); await expect(page.getByRole('textbox', { name: 'File name', exact: true })).toHaveValue('Editing test (2)');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click(); expect(requests).toHaveLength(1); expect(await Promise.all((await readdir(output)).map(async name => [name, (await readFile(join(output, name))).toString('base64')]))).toEqual(beforeCancel);
  await page.getByRole('button', { name: 'Save as…', exact: true }).click(); await page.getByRole('textbox', { name: 'File name', exact: true }).press('Escape');
  await expect(page.getByRole('button', { name: 'Save as…', exact: true })).toBeVisible(); expect(requests).toHaveLength(1); expect(await Promise.all((await readdir(output)).map(async name => [name, (await readFile(join(output, name))).toString('base64')]))).toEqual(beforeCancel);
  await page.getByRole('button', { name: 'Save as…', exact: true }).click(); await page.setViewportSize({ width: 390, height: 700 });
  const field = page.getByRole('textbox', { name: 'File name', exact: true }); await field.fill('设计.PDF');
  const dialog = page.getByRole('dialog', { name: 'Export design', exact: true }); const box = (await dialog.boundingBox())!; expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(390); expect(box.y + box.height).toBeLessThanOrEqual(700);
  await page.screenshot({ path: join(folderScreenshots, 'task1-long-folder-narrow.png') });
  await field.press('Enter'); await expect(page.getByRole('status', { name: 'Export progress', exact: true })).toHaveText('PDF saved · 1 page · 5 artboards', { timeout: 30000 });
  expect(requests).toHaveLength(2); expect(requests[1]).toMatchObject({ overwrite: false, exportName: '设计', outputDirectory: output, artboardIds: requests[0]!.artboardIds });
  expect(await readFile(join(output, 'Editing test.pdf'), 'utf8')).toBe('owned existing PDF bytes'); expect((await readFile(join(output, '设计.pdf'))).subarray(0, 5).toString()).toBe('%PDF-');
  expect((await PDFDocument.load(await readFile(join(output, '设计.pdf')))).getPageCount()).toBe(1);
  expect((await readdir(output)).sort()).toEqual(['Editing test.pdf', '设计.pdf']);
  await expect(page.getByRole('button', { name: 'Replace', exact: true })).toHaveCount(0);
});

test('explicit Replace publishes over an owned existing PDF only after the choice', async ({ page, design }) => {
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'task.rename', name: '设计 · 支付' }] });
  const output = join(design.project.root, 'replace-owned'); await mkdir(output); await writeFile(join(output, '设计 · 支付 - Page.pdf'), 'owned original');
  await design.open({ properties: false, view: 'initial' }); await (await taskAction(page, 'Export')).click(); await chooseExportFolder(page, output); await page.getByLabel('Export format', { exact: true }).selectOption('pdf');
  const requests: Record<string, unknown>[] = [];
  page.on('request', request => { if (request.method() === 'POST' && new URL(request.url()).pathname === '/commands') { const body = request.postDataJSON(); if (body.command === 'export pdf') requests.push(body.input); } });
  await page.getByRole('button', { name: 'Export PDF', exact: true }).click(); await expect(page.getByRole('button', { name: 'Replace', exact: true })).toBeVisible();
  expect(await readFile(join(output, '设计 · 支付 - Page.pdf'), 'utf8')).toBe('owned original');
  await page.getByRole('button', { name: 'Replace', exact: true }).click(); await expect(page.getByRole('status', { name: 'Export progress', exact: true })).toHaveText('PDF saved · 1 page', { timeout: 30000 });
  expect(requests).toHaveLength(2); expect(requests[0]).toMatchObject({ overwrite: false, exportName: '设计 · 支付 - Page', includeManifest: false, pdfLayout: 'pages' }); expect(requests[1]).toEqual({ ...requests[0], overwrite: true });
  expect((await readFile(join(output, '设计 · 支付 - Page.pdf'))).subarray(0, 5).toString()).toBe('%PDF-'); expect(await readdir(output)).toEqual(['设计 · 支付 - Page.pdf']); await expect(page.getByRole('button', { name: 'Replace', exact: true })).toHaveCount(0);
});


test('All-five publishes exactly one task-named canvas PDF without sidecars', async ({ page, design }) => {
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'task.rename', name: '中文 · 全画布' }, { type: 'variant.create', variantId: crypto.randomUUID(), artboards: Array.from({ length: 3 }, (_, index) => ({ ...design.artboard, id: crypto.randomUUID(), name: `Extra ${index + 1}` })) }] });
  const output = join(design.project.root, 'canvas-owned'); await mkdir(output);
  await design.open({ properties: false, view: 'initial' }); await (await taskAction(page, 'Export')).click(); await chooseExportFolder(page, output);
  await page.getByLabel('Export format', { exact: true }).selectOption('pdf'); await page.getByLabel('Export scope', { exact: true }).selectOption('all');
  await page.getByRole('button', { name: 'Export PDF', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Export progress', exact: true })).toHaveText('PDF saved · 1 page · 5 artboards', { timeout: 30000 });
  expect(await readdir(output)).toEqual(['中文 · 全画布.pdf']);
  const bytes = await readFile(join(output, '中文 · 全画布.pdf')); const pdf = await PDFDocument.load(bytes);
  const inverse = await page.locator('.canvas-world').evaluate(element => Number((element as HTMLElement).style.getPropertyValue('--dc-inv-zoom')));
  expect(pdf.getPageCount()).toBe(1);
  expect(pdf.getPage(0).getWidth()).toBeCloseTo(2496 + 64 * inverse, 8);
  expect(pdf.getPage(0).getHeight()).toBeCloseTo(1200 + (175 + 95 + 64) * inverse, 8);
  await mkdir(screenshots, { recursive: true }); await writeFile(join(screenshots, 'task2-owned-five-canvas.pdf'), bytes);
  await page.screenshot({ path: join(screenshots, 'task2-one-page-five-boards.png') });
});

test('All PDF uses precise live fitted theme and zoom and invalidates a pending collision when view changes', async ({ page, design }) => {
  const output = join(design.project.root, 'presentation-owned'); await mkdir(output); await writeFile(join(output, 'Editing test.pdf'), 'owned original');
  await design.open({ properties: false, view: 'initial' });
  const live = () => page.locator('.dc-canvas').evaluate(element => ({ theme: element.getAttribute('data-theme'), zoom: 1 / Number((element.querySelector('.canvas-world') as HTMLElement).style.getPropertyValue('--dc-inv-zoom')) }));
  const initial = await live(); expect(initial.zoom).not.toBe(1);
  const requests: Record<string, unknown>[] = [];
  let release!: () => void; const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/commands', async route => { const body = route.request().postDataJSON(); if (body.command === 'export pdf') { requests.push(body.input); if (requests.length === 1) await gate; } await route.continue(); });
  await (await taskAction(page, 'Export')).click(); await chooseExportFolder(page, output); await page.getByLabel('Export format', { exact: true }).selectOption('pdf'); await page.getByLabel('Export scope', { exact: true }).selectOption('all');
  await page.getByRole('button', { name: 'Export PDF', exact: true }).click();
  await expect.poll(() => requests.length).toBe(1); expect(requests[0]!.canvasPresentation).toMatchObject({ theme: initial.theme }); expect((requests[0]!.canvasPresentation as { zoom: number }).zoom).toBeCloseTo(initial.zoom, 14); expect((requests[0]!.canvasPresentation as { zoom: number }).zoom).not.toBe(Math.round(initial.zoom * 100) / 100);
  await page.keyboard.press('Escape'); await page.getByRole('button', { name: /^Zoom: \d+%$/ }).click();
  await page.getByLabel('Canvas theme', { exact: true }).selectOption('warm');
  const zoom = page.getByRole('spinbutton', { name: 'Canvas zoom percent', exact: true }); await zoom.fill('71.3'); await zoom.press('Enter'); await page.keyboard.press('Escape');
  release(); await (await taskAction(page, 'Export')).click();
  await expect(page.getByRole('button', { name: 'Export PDF', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Replace', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Export PDF', exact: true }).click(); await expect(page.getByRole('button', { name: 'Replace', exact: true })).toBeVisible();
  expect((requests[1]!.canvasPresentation as { zoom: number }).zoom).toBeCloseTo((await live()).zoom, 14); expect(requests[1]!.canvasPresentation).toMatchObject({ theme: 'warm' });
  expect(await readFile(join(output, 'Editing test.pdf'), 'utf8')).toBe('owned original');
});
