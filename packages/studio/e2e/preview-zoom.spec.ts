import { test, expect, core, ids } from './fixture.js';

test('preview fits large boards, keeps its controls visible and zooms inside the projection', async ({ page, design }) => {
  const task = await core.readTask(design.project, design.taskId);
  const second = task.variants[0]!.artboards[1]!.id;
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [
    { type: 'artboard.replace', artboard: { ...design.artboard, width: 1440, height: 900,
      interactions: [{ triggerNodeId: ids[0]!, event: 'click', action: { type: 'navigate', targetArtboardId: second } }] } },
  ] });
  await page.setViewportSize({ width: 1120, height: 680 });
  await design.open({ properties: false, view: 'initial' });
  const world = page.locator('.canvas-world');
  const transform = await world.evaluate(el => el.style.transform);
  const play = page.getByRole('button', { name: 'Preview prototype' });
  await play.click();
  const preview = page.getByRole('dialog', { name: 'Prototype preview' });
  const viewport = preview.locator('.preview-viewport');
  const toolbar = preview.getByRole('group', { name: 'Preview controls' });
  const frame = preview.locator('iframe');
  const button = (name: string) => toolbar.getByRole('button', { name, exact: true });
  const fits = async () => {
    await expect(button('Fit to window')).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => viewport.evaluate(el => el.scrollHeight - el.clientHeight + el.scrollWidth - el.clientWidth)).toBe(0);
    const rect = (await toolbar.boundingBox())!;
    expect(rect.height).toBeLessThan(42);
    expect((await frame.boundingBox())!.y).toBeGreaterThan(rect.y + rect.height);
  };
  await fits();
  const width = async () => (await frame.boundingBox())!.width;
  const initial = await width();
  expect(initial).toBeLessThan(1120);
  await button('Zoom in').click();
  await expect.poll(width).toBeGreaterThan(initial);
  await button('Zoom out').click();
  await expect.poll(width).toBeCloseTo(initial, 0);
  await button('Actual size').click();
  await expect.poll(width).toBe(1440);
  await expect(button('Actual size')).toHaveText('100%');
  await frame.contentFrame().locator('body').dispatchEvent('wheel', { ctrlKey: true, deltaY: -20, clientX: 720, clientY: 450 });
  await expect.poll(width).toBeGreaterThan(1440);
  const magnified = await width();
  await frame.contentFrame().locator('body').evaluate(body => {
    const doc = body.ownerDocument;
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
      doc.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { scale: .75, clientX: 720, clientY: 450 }));
    }
  });
  await expect.poll(width).toBeCloseTo(magnified * .75, 0);
  await expect(toolbar).toBeInViewport();
  await page.keyboard.press('0');
  await fits();
  await page.setViewportSize({ width: 590, height: 480 });
  await fits();
  await expect.poll(width).toBeLessThan(590);
  await frame.contentFrame().locator('[data-dc-id]').first().click();
  await expect(frame).toHaveAttribute('title', 'Prototype: Second');
  await fits();
  await button('Back').click();
  await expect(frame).toHaveAttribute('title', 'Prototype: Page');
  await page.keyboard.press('1');
  await expect.poll(width).toBe(1440);
  await button('Restart').click();
  await fits();
  await page.setViewportSize({ width: 1120, height: 680 });
  await page.keyboard.press('Escape');
  await expect(play).toBeFocused();
  await expect.poll(async () => world.evaluate(el => el.style.transform)).toBe(transform);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});

test('toolbar shortcuts switch from comments and protect input and preview focus', async ({ page, design }) => {
  await design.open({ properties: false });
  const tool = (name: string) => page.getByRole('button', { name, exact: true });
  await page.frameLocator('.gjs-frame').getByText('Layer 1', { exact: true }).click();
  for (const [name, key] of [['Hand', 'H'], ['Select', 'V'], ['Text tool', 'T'], ['Artboard tool', 'A'], ['Note tool', 'N'], ['Comments', 'C']] as const) {
    await expect(tool(name)).toHaveAttribute('aria-keyshortcuts', key);
    await expect(tool(name)).toHaveAttribute('title', new RegExp('\\(' + key + '\\)'));
    await page.keyboard.press(key.toLowerCase());
    await expect(tool(name)).toHaveAttribute('aria-pressed', 'true');
  }
  await page.keyboard.press('h');
  await expect(tool('Hand')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('c');
  await page.frameLocator('.gjs-frame').getByText('Layer 1', { exact: true }).click();
  const input = page.getByRole('textbox', { name: 'Comment body', exact: true });
  await input.pressSequentially('chvtan');
  await expect(input).toHaveValue('chvtan');
  await expect(tool('Comments')).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('dialog', { name: 'New comment' }).getByRole('button', { name: /Cancel/ }).click();
  await page.keyboard.press('c');
  await expect(tool('Select')).toHaveAttribute('aria-pressed', 'true');
  await tool('Preview prototype').click();
  await page.keyboard.press('c');
  await page.keyboard.press('h');
  await page.keyboard.press('Escape');
  await expect(tool('Select')).toHaveAttribute('aria-pressed', 'true');
});

test('history shortcuts use the Studio undo stack', async ({ page, design }) => {
  await design.open({ properties: false });
  await page.keyboard.press('n');
  await page.mouse.click(950, 850);
  const input = page.getByRole('textbox', { name: 'Canvas item text', exact: true });
  await input.fill('Keyboard note');
  await input.press('Control+Enter');
  const note = page.locator('[data-item-type=note]');
  await expect(note).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await page.keyboard.press('Control+z');
  await expect(note).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Redo', exact: true })).toBeEnabled();
  await page.keyboard.press('Control+Shift+z');
  await expect(note).toHaveCount(1);
});
