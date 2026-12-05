import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { chooseExportFolder, test, expect, taskAction } from './fixture.js';

test('folder selection, primary action and explicit connection check retain the export state without replay', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' }); await (await taskAction(page, 'Export')).click();
  const destination = '/tmp/synthetic-export/设计';
  const primary = page.getByRole('button', { name: 'Export PNG', exact: true }); await expect(primary).toBeDisabled();
  await chooseExportFolder(page, destination); await expect(primary).toBeEnabled();
  expect(await page.locator('.export-destination input').count()).toBe(0);
  const style = await primary.evaluate(button => { const css = getComputedStyle(button); return { background: css.backgroundColor, color: css.color, width: button.getBoundingClientRect().width, fieldset: button.closest('fieldset')!.getBoundingClientRect().width }; });
  expect(style.background).not.toBe(style.color); expect(style.width).toBeCloseTo(style.fieldset, 0);
  await primary.focus(); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab'); expect(await primary.evaluate(button => getComputedStyle(button).outlineStyle)).toBe('solid');
  const screenshots = resolve('docs/superpowers/plans/2026-11-16-export-folder-control'); await mkdir(screenshots, { recursive: true });
  await page.screenshot({ path: resolve(screenshots, 'task1-selected-desktop.png') });
  await chooseExportFolder(page, null); await expect(page.getByRole('button', { name: 'Change folder, 设计', exact: true })).toHaveAttribute('title', destination);
  let exports = 0;
  await page.route('**/commands', async route => { if (route.request().postDataJSON().command === 'export png') { exports++; await route.abort('failed'); } else await route.continue(); });
  await primary.click(); await expect(page.getByRole('status', { name: 'Export progress', exact: true })).toHaveText('Connection lost. Check the selected folder before retrying.');
  await expect(primary).toBeDisabled(); await expect(page.getByRole('button', { name: 'Change folder, 设计', exact: true })).toHaveAttribute('title', destination);
  let manifests = 0; page.on('request', request => { if (new URL(request.url()).pathname.endsWith('/manifest')) manifests++; });
  await page.getByRole('button', { name: 'Check connection', exact: true }).click();
  await expect(page.getByText('The service is reachable.', { exact: false })).toBeVisible(); await expect(primary).toBeEnabled();
  expect(exports).toBe(1); expect(manifests).toBe(0);
  await page.screenshot({ path: resolve(screenshots, 'task1-recovery-desktop.png') });
  await primary.click(); await expect.poll(() => exports).toBe(2);
});

test('keeps the completed Current-artboard PDF distinct after an All-five export disconnects', async ({ page, design }) => {
  const { core } = await import('./fixture.js');
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'variant.create', variantId: crypto.randomUUID(), artboards: Array.from({ length: 3 }, (_, index) => ({ ...design.artboard, id: crypto.randomUUID(), name: `Synthetic extra ${index + 1}` })) }] });
  await design.open({ properties: false, view: 'initial' }); await (await taskAction(page, 'Export')).click();
  await chooseExportFolder(page, '/tmp/synthetic-known-pdf'); await page.getByLabel('Export format', { exact: true }).selectOption('pdf');
  const commands: { artboardIds: string[] }[] = [];
  let release!: () => void;
  await page.route('**/commands', async route => {
    const body = route.request().postDataJSON(); if (body.command !== 'export pdf') { await route.continue(); return; }
    commands.push(body.input);
    if (commands.length === 1) await route.fulfill({ json: { ok: true, data: { taskRevision: 2, results: [{ artboardId: body.input.artboardIds[0], ok: true, destination: '/tmp/synthetic-known-pdf/export.pdf' }], manifest: '/tmp/synthetic-known-pdf/manifest.json' } } });
    else { await new Promise<void>(done => { release = done; }); await route.abort('failed'); }
  });
  await page.getByRole('button', { name: 'Export PDF', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Export progress', exact: true })).toHaveText('PDF saved · 1 page');
  await page.getByLabel('Export scope', { exact: true }).selectOption('all');
  await page.getByRole('button', { name: 'Export PDF', exact: true }).click();
  const latest = page.getByRole('status', { name: 'Export progress', exact: true });
  await expect(latest).toHaveText('Exporting 5 artboards…');
  await expect(page.getByLabel('Previous export', { exact: true })).toHaveText('Previous export: PDF · 1 page saved');
  release(); await expect(latest).toHaveText('Connection lost. Check the selected folder before retrying.');
  await expect(page.getByLabel('Previous export', { exact: true })).toHaveText('Previous export: PDF · 1 page saved');
  await expect(page.locator('.export-panel')).not.toContainText('/tmp/'); await expect(page.locator('.export-panel')).not.toContainText('revision'); await expect(page.locator('.export-panel')).not.toContainText('manifest.json');
  await expect(page.getByLabel('Export scope', { exact: true })).toHaveValue('all'); await expect(page.getByRole('button', { name: 'Export PDF', exact: true })).toBeDisabled();
  expect(commands.map(command => command.artboardIds.length)).toEqual([1, 5]);
  const screenshots = resolve('docs/superpowers/plans/2026-11-16-export-disconnect-and-open-positional'); await mkdir(screenshots, { recursive: true });
  await page.screenshot({ path: resolve(screenshots, 'task2-previous-known-and-latest-unknown.png') });
});

test('preserves a completed Current-artboard report beside a later structured All-five failure', async ({ page, design }) => {
  const { core } = await import('./fixture.js');
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'variant.create', variantId: crypto.randomUUID(), artboards: Array.from({ length: 3 }, (_, index) => ({ ...design.artboard, id: crypto.randomUUID(), name: `Synthetic failure ${index + 1}` })) }] });
  await design.open({ properties: false, view: 'initial' }); await (await taskAction(page, 'Export')).click();
  await chooseExportFolder(page, '/tmp/synthetic-completed-A'); await page.getByLabel('Export format', { exact: true }).selectOption('pdf');
  let exports = 0;
  await page.route('**/commands', async route => {
    const body = route.request().postDataJSON(); if (body.command !== 'export pdf') { await route.continue(); return; }
    exports++;
    if (exports === 1) await route.fulfill({ json: { ok: true, data: { taskRevision: 2, results: [{ artboardId: body.input.artboardIds[0], ok: true, destination: '/tmp/synthetic-completed-A/export.pdf' }], manifest: '/tmp/synthetic-completed-A/manifest.json' } } });
    else await route.fulfill({ status: 400, json: { ok: false, error: { code: 'PARTIAL_FAILURE', message: 'Synthetic export failed', details: { taskRevision: 2, results: body.input.artboardIds.map((artboardId: string) => ({ artboardId, ok: false, destination: '/tmp/synthetic-failed-B/export.pdf', error: { code: 'DESTINATION_EXISTS', message: 'Existing file retained' } })), manifest: '/tmp/synthetic-failed-B/manifest.json' } } } });
  });
  await page.getByRole('button', { name: 'Export PDF', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Export progress', exact: true })).toHaveText('PDF saved · 1 page');
  await chooseExportFolder(page, '/tmp/synthetic-failed-B'); await page.getByLabel('Export scope', { exact: true }).selectOption('all'); await page.getByRole('button', { name: 'Export PDF', exact: true }).click();
  await expect(page.getByRole('status', { name: 'Export progress', exact: true })).toHaveText('0 of 5 artboards exported');
  await expect(page.getByText('export.pdf already exists.', { exact: true })).toHaveCount(1);
  await expect(page.locator('.export-panel li')).toHaveCount(0);
  await expect(page.getByLabel('Previous export', { exact: true })).toHaveText('Previous export: PDF · 1 page saved');
  await expect(page.locator('.export-panel')).not.toContainText('/tmp/'); await expect(page.locator('.export-panel')).not.toContainText('revision'); await expect(page.locator('.export-panel')).not.toContainText('manifest.json');
  await expect(page.getByRole('button', { name: 'Change folder, synthetic-failed-B', exact: true })).toHaveAttribute('title', '/tmp/synthetic-failed-B'); await expect(page.getByRole('button', { name: 'Export PDF', exact: true })).toBeEnabled(); expect(exports).toBe(2);
});
