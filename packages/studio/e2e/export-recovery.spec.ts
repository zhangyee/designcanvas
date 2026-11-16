import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chooseExportFolder, test, expect, taskAction } from './fixture.js';

test('folder selection, primary action and explicit connection check retain the export state without replay', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' }); await (await taskAction(page, 'Export')).click();
  const destination = '/tmp/synthetic-export/设计';
  const primary = page.getByRole('button', { name: 'Export PNG', exact: true }); await expect(primary).toBeDisabled();
  await chooseExportFolder(page, destination); await expect(primary).toBeEnabled();
  expect(await page.getByRole('textbox', { name: 'Export destination', exact: true }).count()).toBe(0);
  const style = await primary.evaluate(button => { const css = getComputedStyle(button); return { background: css.backgroundColor, color: css.color, width: button.getBoundingClientRect().width, fieldset: button.closest('fieldset')!.getBoundingClientRect().width }; });
  expect(style.background).not.toBe(style.color); expect(style.width).toBeCloseTo(style.fieldset, 0);
  await primary.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab'); expect(await primary.evaluate(button => getComputedStyle(button).outlineStyle)).toBe('solid');
  const screenshots = resolve('docs/superpowers/plans/2026-11-15-variant-rename-and-export'); await mkdir(screenshots, { recursive: true });
  await page.screenshot({ path: resolve(screenshots, 'task-4-export-selected.png') });
  await chooseExportFolder(page, null); await expect(page.getByLabel('Export destination', { exact: true })).toHaveText(destination);
  let exports = 0;
  await page.route('**/commands', async route => { if (route.request().postDataJSON().command === 'export png') { exports++; await route.abort('failed'); } else await route.continue(); });
  await primary.click(); await expect(page.getByRole('alert').filter({ hasText: 'outcome is unknown' })).toBeVisible();
  await expect(primary).toBeDisabled(); await expect(page.getByLabel('Export destination', { exact: true })).toHaveText(destination);
  let manifests = 0; page.on('request', request => { if (new URL(request.url()).pathname.endsWith('/manifest')) manifests++; });
  await page.getByRole('button', { name: 'Check connection', exact: true }).click();
  await expect(page.getByText('The service is reachable.', { exact: false })).toBeVisible(); await expect(primary).toBeEnabled();
  expect(exports).toBe(1); expect(manifests).toBe(0);
  await page.screenshot({ path: resolve(screenshots, 'task-4-export-recovery.png') });
  await primary.click(); await expect.poll(() => exports).toBe(2);
});
