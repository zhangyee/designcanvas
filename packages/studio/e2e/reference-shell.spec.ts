import { test, expect, core, ids } from './fixture.js';

test('overview is unobstructed and Properties reclaims exactly its dock width with keyboard focus return', async ({ page, design }) => {
  await page.setViewportSize({ width: 1097, height: 850 });
  await design.open({ properties: false, view: 'initial' });
  await expect(page.getByRole('complementary', { name: 'Design properties' })).toHaveCount(0);
  const canvas = page.getByRole('region', { name: 'Design canvas', exact: true });
  expect((await canvas.boundingBox())!.width).toBe(1097);
  await page.screenshot({ path: '.superpowers/sdd/2026-10-23-studio-reference-ui/task-2-overview.png' });
  const properties = page.getByRole('button', { name: 'Properties', exact: true });
  await properties.click();
  await expect(page.getByRole('tab', { name: 'Properties', exact: true })).toBeVisible();
  expect((await canvas.boundingBox())!.width).toBe(797);
  await page.screenshot({ path: '.superpowers/sdd/2026-10-23-studio-reference-ui/task-2-properties.png' });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('complementary', { name: 'Design properties' })).toHaveCount(0);
  await expect(properties).toBeFocused();
  expect((await canvas.boundingBox())!.width).toBe(1097);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});

test('selecting an artboard or a canvas layer opens the context dock and narrow screens retain canvas width', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' });
  await page.getByLabel('Move artboard Page', { exact: true }).click({ position: { x: 35, y: 12 } });
  await expect(page.getByLabel('Artboard width', { exact: true })).toBeVisible();
  await expect(page.locator('.canvas-artboard').first()).toHaveClass(/dc-selected/);
  await page.getByRole('button', { name: 'Close properties', exact: true }).click();
  await page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`).click();
  await expect(page.getByLabel('Text content', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Second #/ })).toBeEnabled();
  await page.getByRole('button', { name: /^Second #/ }).click();
  await expect(page.locator('.canvas-artboard').nth(1)).toHaveClass(/dc-selected/);
  await expect(page.locator('.canvas-artboard').first()).not.toHaveClass(/dc-selected/);
  await page.getByRole('button', { name: 'Close properties', exact: true }).click();
  await page.setViewportSize({ width: 650, height: 850 });
  await page.getByRole('button', { name: 'Properties', exact: true }).click();
  expect((await page.getByRole('region', { name: 'Design canvas', exact: true }).boundingBox())!.width).toBe(650);
  await page.keyboard.press('Escape');
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});

test('artboard and layer context commit width background radius and text once per action and survive reload', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' });
  await page.getByRole('button', { name: 'Properties', exact: true }).click();
  for (const [label, value, revision] of [['Artboard width', '850', 2], ['Artboard background', '#ddeeff', 3], ['Artboard radius', '12px', 4]] as const) {
    await page.getByLabel(label, { exact: true }).fill(value); await page.getByLabel(label, { exact: true }).press('Tab');
    await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(revision);
  }
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Typography', exact: true })).toBeVisible();
  await page.getByLabel('Text content', { exact: true }).fill('<script>window.shellExecuted = true</script>'); await page.getByLabel('Text content', { exact: true }).press('Tab');
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(5);
  await page.getByRole('tab', { name: 'Code', exact: true }).click();
  await expect(page.getByLabel('Projection HTML', { exact: true })).toContainText('&lt;script&gt;');
  expect(await page.evaluate(() => (window as unknown as { shellExecuted?: boolean }).shellExecuted)).toBeUndefined();
  await page.getByRole('tab', { name: 'Tweaks', exact: true }).click(); await expect(page.getByLabel('Min width', { exact: true })).toBeVisible();
  await page.reload(); await page.getByRole('button', { name: 'Properties', exact: true }).click();
  await expect(page.getByLabel('Artboard width', { exact: true })).toHaveValue('850');
  await expect(page.getByLabel('Artboard background', { exact: true })).toHaveValue('#ddeeff');
  await expect(page.getByLabel('Artboard radius', { exact: true })).toHaveValue('12px');
  await expect(page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`)).toHaveText('<script>window.shellExecuted = true</script>');
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(5);
});

test('task actions and both static Play modes remain reachable without revisions', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' }); await page.getByRole('button', { name: 'Task menu', exact: true }).click();
  await page.getByRole('button', { name: 'Versions', exact: true }).click();
  await expect(page.getByLabel('Snapshot name', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New variant', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Export', exact: true }).click(); await expect(page.getByLabel('Export format', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  for (const mode of ['Play on canvas', 'Play full screen']) {
    await page.getByRole('button', { name: 'Preview prototype', exact: true }).click(); await page.getByRole('button', { name: mode, exact: true }).click();
    const preview = page.getByRole('region', { name: 'Prototype preview', exact: true }); await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute('data-mode', mode === 'Play full screen' ? 'fullscreen' : 'canvas');
    await page.getByRole('button', { name: 'Close preview', exact: true }).click();
  }
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});

test('saving a Tweaks field keeps the selected Tweaks tab and the canonical style', async ({ page, design }) => {
  await design.open();
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  await page.getByRole('tab', { name: 'Tweaks', exact: true }).click();
  await page.getByLabel('Min width', { exact: true }).fill('120px');
  await page.getByLabel('Min width', { exact: true }).press('Tab');
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
  await expect(page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`)).toHaveCSS('min-width', '120px');
  await expect(page.getByRole('tab', { name: 'Tweaks', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel('Min width', { exact: true })).toHaveValue('120px');
});

for (const intent of ['Code', 'closed'] as const) test(`an unchanged selection refresh preserves ${intent} dock intent`, async ({ page, design }) => {
  await design.open();
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  if (intent === 'Code') await page.getByRole('tab', { name: 'Code', exact: true }).click();
  else await page.getByRole('button', { name: 'Close properties', exact: true }).click();
  const artboard = structuredClone(design.artboard);
  (artboard.projectData.pages as { component: { components: { components: { content: string }[] }[] } }[])[0]!.component.components[0]!.components[0]!.content = 'External refresh with same selected ID';
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard }] });
  await expect(page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`)).toHaveText('External refresh with same selected ID');
  if (intent === 'Code') {
    await expect(page.getByLabel('Projection HTML', { exact: true })).toContainText('External refresh with same selected ID');
    await expect(page.getByRole('tab', { name: 'Code', exact: true })).toHaveAttribute('aria-selected', 'true');
  } else await expect(page.getByRole('complementary', { name: 'Design properties' })).toHaveCount(0);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});

test('light and warm view themes carry through to Properties and floating menus without canonical writes', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' });
  await page.getByRole('button', { name: 'Properties', exact: true }).click();
  for (const theme of ['light', 'warm']) {
    await page.getByLabel('Canvas theme', { exact: true }).selectOption(theme);
    await expect(page.getByRole('complementary', { name: 'Design properties' })).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(page.getByRole('tab', { name: 'Properties', exact: true })).toHaveCSS('color', 'rgb(32, 32, 32)');
    await page.getByRole('button', { name: 'Task menu', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Task actions' })).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await page.keyboard.press('Escape');
    await page.locator('.canvas-artboard').first().hover();
    await page.getByLabel('Play Page', { exact: true }).click();
    await expect(page.locator('.dc-play[open] .dc-menu')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await page.getByLabel('Play Page', { exact: true }).press('Escape');
  }
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});
