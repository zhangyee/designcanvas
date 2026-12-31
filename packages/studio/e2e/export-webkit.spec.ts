import { mkdir, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { chooseExportFolder, expect, taskAction, test } from './fixture.js';

test.use({ nativeExport: true });

test('Studio publishes a PNG and canvas PDF through WebKit with Orca unavailable', async ({ page, design }) => {
  test.setTimeout(90_000);
  const output = join(design.project.root, 'exports');
  await mkdir(output);
  await design.open({ properties: false, view: 'initial' });
  await (await taskAction(page, 'Export')).click();
  await chooseExportFolder(page, output);
  const progress = page.getByRole('status', { name: 'Export progress', exact: true });
  await page.getByRole('button', { name: 'Export PNG', exact: true }).click();
  await expect(progress).toHaveText('1 image saved', { timeout: 30_000 });
  const pngs = (await readdir(output)).filter(name => name.endsWith('.png'));
  expect(pngs.length).toBeGreaterThan(0);
  const png = await readFile(join(output, pngs[0]!));
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

  await page.getByLabel('Export format', { exact: true }).selectOption('pdf');
  await page.getByLabel('Export scope', { exact: true }).selectOption('all');
  await page.getByRole('button', { name: 'Export PDF', exact: true }).click();
  await expect(progress).toHaveText('PDF saved · 1 page · 2 artboards', { timeout: 30_000 });
  const pdfs = (await readdir(output)).filter(name => name.endsWith('.pdf'));
  expect(pdfs).toHaveLength(1);
  expect((await PDFDocument.load(await readFile(join(output, pdfs[0]!)))).getPageCount()).toBe(1);
});
