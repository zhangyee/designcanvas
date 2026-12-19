import type { Page } from '@playwright/test';
import { runtimeToken } from '../../server/src/runtime.js';
import { core, expect, test } from './fixture.js';

async function claimConnection(tab: Page, design: { origin: string; project: core.ProjectContext }, taskId: string) {
  const authorization = `Bearer ${await runtimeToken(design.project)}`;
  await tab.goto(design.origin + '/connect');
  await expect(tab.getByRole('heading', { name: 'Open DesignCanvas Studio' })).toBeVisible();
  await expect(tab.locator('main')).toHaveAttribute('data-project', design.project.projectHash);
  const connectionId = await tab.locator('#connection-id').textContent();
  expect(connectionId).toMatch(/^[0-9a-f-]{36}$/);
  const claim = () => fetch(design.origin + '/internal/connect', {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ taskId, connectionId }),
  });
  expect((await claim()).ok).toBe(true);
  await expect(tab).toHaveURL(design.origin + '/studio?taskId=' + taskId);
  return claim;
}

test('an embedded browser opens the exact task and can reuse its local Studio tab', async ({ browser, page, design }) => {
  const attach = async (tab: Page, taskId: string) => {
    const claim = await claimConnection(tab, design, taskId);
    await expect(tab.getByRole('region', { name: 'Design canvas' })).toBeVisible();
    await expect.poll(async () => (await claim()).json()).toEqual({ opened: true });
  };
  await attach(page, design.taskId);
  await expect(page.locator('.gjs-editor')).toHaveCount(1);
  const other = await browser.newContext();
  try {
    expect((await other.request.get(page.url())).status()).toBe(401);
  } finally {
    await other.close();
  }
  const second = await core.createTask(design.project, { name: 'Same-tab second task' });
  const staleTab = await page.context().newPage();
  await attach(staleTab, design.taskId);
  await attach(page, second.taskId);
  await expect(page.getByText('Review your design brief', { exact: true })).toBeVisible();
  expect((await staleTab.reload())?.status()).toBe(403);
  await expect(staleTab.getByText('Same-tab second task', { exact: true })).toHaveCount(0);
  await staleTab.close();
});

test('a pending Studio bootstrap cannot attach to a different task opened by a second tab', async ({ page, design }) => {
  type PausedPage = Window & { resumeStudioSession?: () => void };
  await page.addInitScript(() => {
    if (location.pathname !== '/studio') return;
    const request = window.fetch.bind(window);
    window.fetch = async (...args) => {
      if (typeof args[0] === 'string' && new URL(args[0], location.href).pathname === '/session') {
        await new Promise<void>(resolve => { (window as PausedPage).resumeStudioSession = resolve; });
      }
      return request(...args);
    };
  });
  const firstClaim = await claimConnection(page, design, design.taskId);
  await page.waitForFunction(() => Boolean((window as PausedPage).resumeStudioSession));
  expect(await (await firstClaim()).json()).toEqual({ opened: false });
  const secondTask = await core.createTask(design.project, { name: 'Other tab task' });
  const secondTab = await page.context().newPage();
  try {
    const secondClaim = await claimConnection(secondTab, design, secondTask.taskId);
    await expect.poll(async () => (await secondClaim()).json()).toEqual({ opened: true });
    const bootstrap = page.waitForResponse(response => new URL(response.url()).pathname === '/session');
    await page.evaluate(() => (window as PausedPage).resumeStudioSession?.());
    expect((await bootstrap).status()).toBe(403);
    await expect(page.getByRole('heading', { name: 'Unable to open this design' })).toBeVisible();
    await expect(page.getByText('Other tab task', { exact: true })).toHaveCount(0);
    expect(await (await firstClaim()).json()).toEqual({ opened: false });
  } finally {
    await secondTab.close();
  }
});
