import { test as base, expect, type Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import * as core from '../../core/src/index.js';
import { startServer, stopServer, runtimeToken } from '../../server/src/runtime.js';
import { board, ids } from '../test/editing-fixture.js';
export { expect, ids, core };
export async function taskAction(page: Page, name: string) {
  const action = page.getByRole('button', { name, exact: true });
  if (!await action.isVisible()) await page.getByRole('button', { name: 'Task menu', exact: true }).click();
  return action;
}
export async function viewOptions(page: Page) {
  if (!await page.getByRole('dialog', { name: 'View options', exact: true }).isVisible()) await page.getByRole('button', { name: /^Zoom: \d+%$/ }).click();
}
export async function viewAction(page: Page, name: string) { await viewOptions(page); return page.getByRole('button', { name, exact: true }); }
export async function zoomControl(page: Page) { await viewOptions(page); return page.getByRole('spinbutton', { name: 'Canvas zoom percent', exact: true }); }
async function smoothPan(page: Page, x: number, y: number) {
  // Fractional paired pulses guarantee trackpad pan classification even when
  // an exact vertical integer correction would otherwise resemble a notch.
  await page.locator('.canvas-viewport').dispatchEvent('wheel', { deltaX: .5, deltaY: y });
  await page.locator('.canvas-viewport').dispatchEvent('wheel', { deltaX: x - .5, deltaY: 0 });
}
export const confirmedBrief: core.BriefV1 = { schemaVersion: 1, goal: 'Edit design', audience: 'Designers', designType: 'web', target: { width: 800, height: 600 }, artboards: [{ name: 'Page', semanticSlot: 'page', width: 800, height: 600 }], designSystem: [], assets: [], preserve: [], mayChange: [], contentAssumptions: [], navigation: [], missingAssets: [], confirmed: true };
export const test = base.extend<{ nativeExport: boolean; design: { project: core.ProjectContext; taskId: string; artboard: core.ArtboardDocumentV1; origin: string; open: (options?: { properties?: boolean; view?: 'initial' | 'editing'; layersExpanded?: boolean }) => Promise<void> } }>({
  nativeExport: [false, { option: true }],
  design: async ({ page, nativeExport }, use) => {
    const browserErrors: string[] = [];
    page.on('pageerror', error => { browserErrors.push(error.message); console.error('Browser error:', error.stack); });
    page.on('console', message => { if (message.type() === 'error') console.error('Browser console:', message.text()); });
    page.on('response', async response => { if (response.status() >= 400) console.error('HTTP', response.status(), response.url(), await response.text().catch(() => '')); });
    const root = await mkdtemp(join(tmpdir(), 'dc-studio-e2e-'));
    const project = await core.initializeProject(root, { runtimeRoot: join(root, 'runtime') });
    const task = await core.createTask(project, { name: 'Editing test' }); const artboard = board();
    await core.applyTransaction(project, { schemaVersion: 1, taskId: task.taskId, baseTaskRevision: 0, operations: [{ type: 'brief.set', brief: confirmedBrief }, { type: 'variant.create', variantId: crypto.randomUUID(), artboards: [artboard, { ...board(), name: 'Second' }] }] });
    const captureEnv = nativeExport
      ? { DESIGNCANVAS_EXPORT_BACKEND: 'webkit', ORCA_CLI_COMMAND: join(root, 'missing-orca') }
      : { DESIGNCANVAS_EXPORT_BACKEND: 'orca', ORCA_CLI_COMMAND: resolve('packages/cli/test/fixtures/fake-orca.mjs'), FAKE_ORCA_MODE: 'export', FAKE_ORCA_PROJECT: root, FAKE_ORCA_LOG: join(root, 'orca.log') };
    const previous = Object.fromEntries(Object.keys(captureEnv).map(key => [key, process.env[key]]));
    Object.assign(process.env, captureEnv);
    let runtime: Awaited<ReturnType<typeof startServer>>;
    const restoreEnv = () => { for (const key of Object.keys(captureEnv)) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; } };
    try { runtime = await startServer(project); } catch (error) { restoreEnv(); throw error; }
    const origin = `http://127.0.0.1:${runtime.port}`;
    const open = async ({ properties = true, view = 'editing', layersExpanded = true }: { properties?: boolean; view?: 'initial' | 'editing'; layersExpanded?: boolean } = {}) => {
      const response = await fetch(`${origin}/internal/open`, { method: 'POST', headers: { authorization: `Bearer ${await runtimeToken(project)}`, 'content-type': 'application/json' }, body: JSON.stringify({ taskId: task.taskId }) });
      const result = await response.json() as { url: string };
      await page.goto(result.url); await expect(page.locator('.gjs-editor')).toHaveCount(1);
      if (view === 'editing') {
        // Geometry/gesture fixtures deliberately start at 1:1 and the original
        // editing origin. Reference tests opt into the real initial overview.
        const zoom = await zoomControl(page);
        await zoom.fill('100'); await zoom.press('Enter'); await page.keyboard.press('Escape');
        const origin = await page.locator('.canvas-world').evaluate(element => {
          const rect = element.getBoundingClientRect();
          return { x: rect.x, y: rect.y };
        });
        await smoothPan(page, origin.x - 60, origin.y - 184);
        // Composited translate3d coordinates use float precision, while CSS
        // matrix serialization drops significant digits. Correct the remaining
        // rendered residual so native ownership oracles retain their exact home.
        const residual = await page.locator('.canvas-world').evaluate(element => { const rect = element.getBoundingClientRect(); return { x: rect.x - 60, y: rect.y - 184 }; });
        if (residual.x || residual.y) await smoothPan(page, residual.x, residual.y);
      }
      if (properties) {
        await (await taskAction(page, 'Properties')).click();
        await page.getByText('Artboard actions', { exact: true }).click();
        await page.getByText('Layer actions', { exact: true }).click();
        // Geometry fixtures expose all layers deliberately; visual tests opt into compact disclosure.
        if (layersExpanded) {
          const disclosure = page.locator('.layer-hierarchy [role=treeitem][aria-expanded=false] > .hierarchy-row > .hierarchy-disclosure');
          while (await disclosure.count()) await disclosure.first().click();
        }
      }
    };
    try { await use({ project, taskId: task.taskId, artboard, origin, open }); expect(browserErrors).toEqual([]); }
    finally { try { await page.close(); await stopServer(project); await rm(root, { recursive: true, force: true }); } finally { restoreEnv(); } }
  },
});

/** Native UI is replaced only at the chooser endpoint; the real client still authenticates its task-scoped POST. */
export async function chooseExportFolder(page: Page, directory: string | null) {
  await page.route('**/tasks/*/export-directory', async route => {
    const request = route.request(); const url = new URL(request.url());
    expect(request.method()).toBe('POST'); expect(request.headers()['x-csrf-token']).toBeTruthy();
    expect(request.headers().origin).toBe(url.origin); expect(request.headers().cookie).toContain('dc-session-'); expect(request.postData()).toBeNull();
    await route.fulfill({ json: { directory } });
  }, { times: 1 });
  await page.getByRole('button', { name: /^(?:Choose folder|Change folder, .+)$/ }).click();
  if (directory !== null) {
    const folder = page.getByRole('button', { name: `Change folder, ${directory.split('/').filter(Boolean).at(-1) ?? '/'}`, exact: true });
    await expect(folder).toHaveAttribute('title', directory); await expect(folder).toHaveAccessibleDescription(directory);
  }
}
