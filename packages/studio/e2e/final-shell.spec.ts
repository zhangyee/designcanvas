import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument, PDFDict, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import { runtimeToken } from '../../server/src/runtime.js';
import { chooseExportFolder, taskAction, test, expect, core } from './fixture.js';

test('a newer task opens as a safe read-only Studio view with upgrade notice and no disk changes', async ({ page, design }) => {
  const root = core.openTask(design.project, design.taskId).root; const path = join(root, 'task.json');
  const manifest = { ...await core.readTask(design.project, design.taskId), schemaVersion: 2, opaqueFutureField: { leave: 'untouched' } };
  const before = JSON.stringify(manifest, null, 3); await writeFile(path, before);
  const projectionPath = join(root, 'projections', `${design.artboard.id}.dc.html`); const projection = await readFile(projectionPath);
  const response = await fetch(`${design.origin}/internal/open`, { method: 'POST', headers: { authorization: `Bearer ${await runtimeToken(design.project)}`, 'content-type': 'application/json' }, body: JSON.stringify({ taskId: design.taskId }) });
  expect(response.status).toBe(200); await page.goto((await response.json() as { url: string }).url);
  await expect(page.getByText(/newer schema.*upgrade|upgrade.*read-only/i)).toBeVisible({ timeout: 1500 });
  await expect(page.locator('.gjs-editor')).toHaveCount(0);
  for (const name of ['Undo', 'Redo']) {
    const action = page.locator('.studio-title-capsule').getByRole('button', { name, exact: true });
    await expect(action).toBeVisible(); await expect(action).toBeDisabled();
  }
  await expect(page.locator('iframe[title="Read-only: Page"]')).toHaveCount(1);
  expect(await readFile(path, 'utf8')).toBe(before); expect(await readFile(projectionPath)).toEqual(projection);
});

test('Studio exports current PNG at 2x through the native contract without a canonical revision', async ({ page, design }) => {
  await design.open(); await (await taskAction(page, 'Export')).click(); const output = join(design.project.root, 'ui-png'); await mkdir(output); const before = await core.readTask(design.project, design.taskId);
  await expect(page.getByRole('button', { name: 'Export PNG', exact: true })).toBeVisible({ timeout: 1500 });
  await page.getByLabel('Export format', { exact: true }).selectOption('png'); await page.getByLabel('PNG scale', { exact: true }).selectOption('2');
  await page.getByLabel('Export scope', { exact: true }).selectOption('current'); await chooseExportFolder(page, output);
  await page.getByRole('button', { name: 'Export PNG', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Export progress' })).toHaveText('1 image saved', { timeout: 20000 });
  const png = await readFile(join(output, `Editing test - Page-${design.artboard.id}.png`)); expect(png.readUInt32BE(16)).toBe(1600); expect(png.readUInt32BE(20)).toBe(1200);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(before.taskRevision); expect(await readdir(output)).toEqual([`Editing test - Page-${design.artboard.id}.png`]);
});

test('Studio shows each native batch partial failure and retains successful files', async ({ page, design }) => {
  await design.open(); await (await taskAction(page, 'Export')).click(); const output = join(design.project.root, 'ui-partial'); await mkdir(output);
  await writeFile(join(output, `Editing test-${design.artboard.id}.png`), 'existing user file');
  await expect(page.getByRole('button', { name: 'Export PNG', exact: true })).toBeVisible({ timeout: 1500 });
  await page.getByLabel('Export scope', { exact: true }).selectOption('all'); await chooseExportFolder(page, output);
  await page.getByRole('button', { name: 'Export PNG', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Export progress' })).toHaveText(/1 of 2.*exported/i, { timeout: 20000 });
  await expect(page.getByText('Images with these names already exist.', { exact: true })).toBeVisible();
  const second = (await core.readTask(design.project, design.taskId)).variants[0]!.artboards[1]!;
  expect((await readFile(join(output, `Editing test-${second.id}.png`))).subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  expect(await readFile(join(output, `Editing test-${design.artboard.id}.png`), 'utf8')).toBe('existing user file');
});

test('Studio exports selected artboards as PDF and uses the frozen 2x PDF rule', async ({ page, design }) => {
  await design.open(); await (await taskAction(page, 'Export')).click(); const output = join(design.project.root, 'ui-pdf'); await mkdir(output);
  await expect(page.getByRole('button', { name: 'Export PNG', exact: true })).toBeVisible({ timeout: 1500 });
  await page.getByLabel('Export format', { exact: true }).selectOption('pdf'); await expect(page.getByLabel('PNG scale', { exact: true })).toHaveCount(0);
  await page.getByLabel('Export scope', { exact: true }).selectOption('selected'); await page.getByRole('checkbox', { name: 'Export Second', exact: true }).check();
  await chooseExportFolder(page, output); await page.getByRole('button', { name: 'Export PDF', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Export progress' })).toHaveText('PDF saved · 1 page', { timeout: 20000 });
  expect((await readFile(join(output, 'Editing test - Second.pdf'))).subarray(0, 5).toString()).toBe('%PDF-');
  expect(await readdir(output)).toEqual(['Editing test - Second.pdf']);
  const pdf = await PDFDocument.load(await readFile(join(output, 'Editing test - Second.pdf'))); expect(pdf.getPageCount()).toBe(1);
  const raster = pdf.getPage(0).node.Resources()!.lookup(PDFName.of('XObject'), PDFDict).values().map(value => pdf.context.lookup(value)).find(value => value instanceof PDFRawStream) as PDFRawStream;
  expect(raster.dict.lookup(PDFName.of('Width'), PDFNumber).asNumber()).toBe(1600); expect(raster.dict.lookup(PDFName.of('Height'), PDFNumber).asNumber()).toBe(1200);
});
