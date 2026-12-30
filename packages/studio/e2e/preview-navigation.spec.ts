import { test, expect, core, ids } from './fixture.js';

test('Play shares history across the picker, arrows, iframe keyboard and prototype links', async ({ page, design }) => {
  const task = await core.readTask(design.project, design.taskId);
  const variant = task.variants[0]!;
  const third = { ...design.artboard, id: crypto.randomUUID(), semanticSlot: 'third', name: 'Third artboard with a much longer name', width: 1920, height: 1200 };
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [
    { type: 'artboard.create', variantId: variant.id, artboard: third },
    { type: 'artboard.replace', artboard: { ...design.artboard,
      interactions: [{ triggerNodeId: ids[0]!, event: 'click', action: { type: 'navigate', targetArtboardId: third.id } }] } },
  ] });
  await design.open({ properties: false });
  const editor = await page.locator('.gjs-frame').elementHandle();
  const play = page.getByRole('button', { name: 'Preview prototype' });
  await play.click();
  const dialog = page.getByRole('dialog', { name: 'Prototype preview' });
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  const picker = button('Switch artboard');
  const frame = dialog.locator('iframe');
  const at = async (index: number, name: string) => {
    await expect(picker).toContainText(name);
    await expect(picker).toContainText(index + ' / 3');
    await expect(frame).toHaveAttribute('title', 'Prototype: ' + name);
    await expect(frame.contentFrame().getByText('Layer 1', { exact: true })).toBeVisible();
  };
  await at(1, 'Page');
  const nextX = (await button('Next artboard').boundingBox())!.x;
  await button('Previous artboard').click();
  await at(3, third.name);
  expect((await button('Next artboard').boundingBox())!.x).toBeCloseTo(nextX, 0);
  await button('Zoom in').click();
  await button('Next artboard').click();
  await at(1, 'Page');
  await expect(button('Fit to window')).toHaveAttribute('aria-pressed', 'true');
  await frame.contentFrame().getByText('Layer 1', { exact: true }).click();
  await at(3, third.name);
  await frame.contentFrame().getByText('Layer 2', { exact: true }).click();
  await expect(frame).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await at(2, 'Second');
  await picker.click();
  await expect(dialog.getByRole('menuitemradio', { checked: true })).toHaveAccessibleName('Second');
  await dialog.getByRole('menuitemradio', { name: 'Page' }).click();
  await at(1, 'Page');
  await button('Back').click();
  await at(2, 'Second');
  await button('Back').click();
  await at(3, third.name);
  await page.keyboard.press('ArrowRight');
  await at(1, 'Page');
  await picker.click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await at(3, third.name);
  await picker.click();
  await page.keyboard.press('Escape');
  await expect(picker).toBeFocused();
  await expect(dialog.getByRole('menu')).toHaveCount(0);
  await button('Restart').click();
  await at(1, 'Page');
  await expect(button('Back')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(play).toBeFocused();
  expect(await editor!.evaluate(element => element === document.querySelector('.gjs-frame'))).toBe(true);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});

test('Play shows the current board on a single-board task without adding history', async ({ page, design }) => {
  const task = await core.readTask(design.project, design.taskId);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1,
    operations: [{ type: 'artboard.delete', artboardId: task.variants[0]!.artboards[1]!.id }] });
  await design.open({ properties: false });
  await page.getByRole('button', { name: 'Preview prototype' }).click();
  const dialog = page.getByRole('dialog', { name: 'Prototype preview' });
  await expect(dialog.getByRole('button', { name: 'Switch artboard' })).toContainText('1 / 1');
  await page.keyboard.press('ArrowRight');
  for (const name of ['Back', 'Previous artboard', 'Next artboard', 'Switch artboard']) {
    await expect(dialog.getByRole('button', { name, exact: true })).toBeDisabled();
  }
});
