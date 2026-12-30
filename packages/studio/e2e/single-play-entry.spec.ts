import { test, expect, core, ids, viewOptions } from './fixture.js';

// Catches a hidden quiet-overview entry, duplicate menu entries, or a return to mode selection.
test('one global Play remains reachable with the task menu open and dock closed and opens fullscreen directly', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' });
  const play = page.getByRole('button', { name: 'Preview prototype', exact: true });
  await expect(play).toHaveCount(1); await expect(play).toBeVisible();
  await expect(page.getByLabel('Design properties', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Task menu', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Task actions' })).toBeVisible(); await expect(play).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible(); await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeVisible();
  await page.keyboard.press('Escape'); await expect(play).toHaveCount(1);
  await viewOptions(page); await play.click();
  const preview = page.getByRole('dialog', { name: 'Prototype preview', exact: true });
  await expect(preview).toBeVisible(); await expect(preview).toHaveAttribute('data-mode', 'fullscreen');
  await expect(page.getByRole('dialog', { name: 'View options' })).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Play options' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^(Play on canvas|Play full screen|Play Page|Play Second)$/ })).toHaveCount(0);
  await page.keyboard.press('Escape'); await expect(play).toBeFocused(); await expect(page.locator('.gjs-editor')).toHaveCount(1);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});

// Catches per-board Play replacing Focus or global Play losing prototype behavior.
test('interactive boards retain Focus then Export and global fullscreen preserves navigation, back and restart', async ({ page, design }) => {
  const task = await core.readTask(design.project, design.taskId); const second = task.variants[0]!.artboards[1]!.id;
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: { ...design.artboard, interactions: [{ triggerNodeId: ids[0]!, event: 'click', action: { type: 'navigate', targetArtboardId: second } }] } }] });
  await design.open({ properties: false, view: 'initial' });
  for (const name of ['Page', 'Second']) {
    const header = page.locator('.canvas-artboard').filter({ has: page.getByRole('textbox', { name: `Artboard title ${name}`, exact: true }) }).locator('.dc-btns');
    expect(await header.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))).toEqual([`Focus ${name}`, `Export ${name}`]);
  }
  const focus = page.getByRole('button', { name: 'Focus Page', exact: true }); await focus.click();
  await expect(page.getByRole('dialog', { name: 'Prototype preview' })).toBeVisible(); await page.keyboard.press('Escape'); await expect(focus).toBeFocused();
  await page.locator('.gjs-frame').evaluate(frame => frame.setAttribute('data-identity', 'retained'));
  const play = page.getByRole('button', { name: 'Preview prototype', exact: true }); await play.click();
  const preview = page.getByRole('dialog', { name: 'Prototype preview' }); await expect(preview).toHaveAttribute('data-mode', 'fullscreen');
  const navigate = () => page.frameLocator('iframe[title="Prototype: Page"]').locator(`[data-dc-id="${ids[0]}"]`).click();
  await navigate(); await expect(preview.locator('iframe')).toHaveAttribute('title', 'Prototype: Second');
  await preview.getByRole('button', { name: 'Back', exact: true }).click(); await expect(preview.locator('iframe')).toHaveAttribute('title', 'Prototype: Page');
  await navigate(); await preview.getByRole('button', { name: 'Restart', exact: true }).click(); await expect(preview.locator('iframe')).toHaveAttribute('title', 'Prototype: Page');
  await expect(preview.locator('iframe')).toHaveAttribute('sandbox', 'allow-same-origin');
  await preview.getByRole('button', { name: 'Close preview', exact: true }).click(); await expect(play).toBeFocused();
  await expect(page.locator('.gjs-editor')).toHaveCount(1); await expect(page.locator('.gjs-frame[data-identity=retained]')).toHaveCount(1);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});

// Catches accidentally exposing preview from the read-only compatibility shell.
test('read-only projections expose no Play entry and cannot open preview', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' });
  await page.route('**/manifest', async route => {
    const response = await route.fetch(); const manifest = await response.json();
    await route.fulfill({ json: { ...manifest, readOnly: true, upgradeNotice: 'Upgrade DesignCanvas before editing this task' } });
  });
  await page.reload(); await expect(page.getByRole('alert')).toContainText('Upgrade DesignCanvas');
  await expect(page.getByRole('region', { name: 'Read-only design', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Preview prototype', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Task menu', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Preview prototype', exact: true })).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Prototype preview' })).toHaveCount(0);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});

// Catches allowing the persistent global control to launch without an active board.
test('global Play is disabled while no artboard is active', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' });
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/commands', async route => { if (route.request().postDataJSON().command === 'context') await held; await route.continue(); });
  try {
    await page.reload({ waitUntil: 'domcontentloaded' });
    const play = page.getByRole('button', { name: 'Preview prototype', exact: true });
    await expect(play).toBeVisible(); await expect(play).toBeDisabled();
    await expect(page.getByRole('dialog', { name: 'Prototype preview' })).toHaveCount(0);
    release(); await expect(play).toBeEnabled();
    expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
  } finally { release(); }
});

test('Focus starts the shared player at an inactive board without changing the next Play entry', async ({ page, design }) => {
  const task = await core.readTask(design.project, design.taskId);
  const second = task.variants[0]!.artboards[1]!;
  await core.applyTransaction(design.project, {
    schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1,
    operations: [{ type: 'artboard.replace', artboard: {
      ...design.artboard, id: second.id, name: second.name,
      interactions: [{ triggerNodeId: ids[0]!, event: 'click', action: { type: 'navigate', targetArtboardId: design.artboard.id } }],
    } }],
  });
  await design.open({ properties: false, view: 'initial' });
  const before = await page.locator('.canvas-world').getAttribute('style');
  const focus = page.getByRole('button', { name: 'Focus Second' });
  await focus.click();
  const preview = page.getByRole('dialog', { name: 'Prototype preview' });
  const button = (name: string) => preview.getByRole('button', { name, exact: true });
  const frame = preview.locator('iframe');
  await expect(preview).toHaveAttribute('data-mode', 'fullscreen');
  await expect(button('Switch artboard')).toContainText('2 / 2');
  await button('Zoom in').click();
  await expect(button('Fit to window')).toHaveAttribute('aria-pressed', 'false');
  await button('Fit to window').click();
  await expect(frame).toHaveAttribute('title', 'Prototype: Second');
  await frame.contentFrame().getByText('Layer 1', { exact: true }).click();
  await expect(frame).toHaveAttribute('title', 'Prototype: Page');
  await button('Back').click();
  await expect(frame).toHaveAttribute('title', 'Prototype: Second');
  await button('Previous artboard').click();
  await expect(frame).toHaveAttribute('title', 'Prototype: Page');
  await button('Restart').click();
  await expect(frame).toHaveAttribute('title', 'Prototype: Second');
  await page.keyboard.press('Escape');
  await expect(focus).toBeFocused();
  await expect(page.locator('.canvas-world')).toHaveAttribute('style', before!);
  await page.getByRole('button', { name: 'Preview prototype' }).click();
  await expect(frame).toHaveAttribute('title', 'Prototype: Page');
  await expect(button('Back')).toBeDisabled();
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});
