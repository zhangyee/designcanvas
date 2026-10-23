import { viewOptions, taskAction, test, expect, ids, core, confirmedBrief } from './fixture.js';
test('one gesture commits once and survives reload', async ({ page, design }) => {
  await design.open();
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  const node = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`);
  await expect(node).toBeVisible();
  const box = (await node.boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + 10); await page.mouse.down();
  await page.mouse.move(box.x + 50, box.y + 22, { steps: 8 }); await page.mouse.up();
  await expect(page.getByRole('status')).toContainText('saved');
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
  await page.reload();
  await expect(page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`)).toHaveCSS('left', '40px');
  await expect(page.locator('.gjs-editor')).toHaveCount(1);
});
test('layer editing, grouping, inspector and session undo persist focused commands', async ({ page, design }) => {
  await design.open();
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  await page.getByRole('button', { name: 'Layer 2', exact: true }).click({ modifiers: ['Shift'] });
  await page.getByRole('button', { name: 'Group', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('saved');
  await (await taskAction(page, 'Undo')).click();
  await expect((await taskAction(page, 'Redo'))).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Layer 1', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  await page.getByLabel('Text content', { exact: true }).fill('Updated heading');
  await page.getByLabel('Text content', { exact: true }).press('Tab');
  await expect(page.getByRole('status')).toContainText('saved'); await page.reload();
  await expect(page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`)).toHaveText('Updated heading');
  await expect((await taskAction(page, 'Undo'))).toBeDisabled();
});
test('starts an immediate gesture on an unselected layer', async ({ page, design }) => {
  await design.open(); const node = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`);
  const box = (await node.boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + 10); await page.mouse.down(); await page.mouse.move(box.x + 50, box.y + 22, { steps: 8 }); await page.mouse.up();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});
test('moves and resizes an explicitly placed artboard, duplicates it, reorders it and reloads canonical positions', async ({ page, design }) => {
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: { ...design.artboard, projectData: { ...design.artboard.projectData, dcCanvas: { x: 0, y: 0 } } } }] });
  await design.open(); const header = page.getByLabel('Move artboard Page', { exact: true }); const box = (await header.boundingBox())!;
  await page.mouse.move(box.x + 5, box.y + 10); await page.mouse.down(); await page.mouse.move(box.x + 45, box.y + 40, { steps: 5 }); await page.mouse.up();
  await expect(page.getByRole('status')).toHaveText('saved'); await page.reload();
  await expect(page.getByLabel('Move artboard Page', { exact: true }).locator('xpath=ancestor::article')).toHaveCSS('left', '40px');
  await (await taskAction(page, 'Properties')).click(); await page.getByText('Artboard actions', { exact: true }).click();
  const width = page.getByLabel('Artboard width', { exact: true }); await width.fill('900'); await width.press('Tab'); await expect(page.getByRole('status')).toHaveText('saved');
  await page.getByRole('button', { name: 'Duplicate artboard', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Page copy/ })).toBeVisible();
  await page.getByRole('button', { name: /^Page copy/ }).click(); await page.getByRole('button', { name: 'Move artboard earlier', exact: true }).click();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).variants[0]!.artboards.map(board => board.name)).toEqual(['Page', 'Page copy', 'Second']);
});
test('resizes, copies, pastes, hides, locks and deletes selected layers', async ({ page, design }) => {
  await design.open(); await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  const handle = page.frameLocator('.gjs-frame').locator('.moveable-control[data-direction="se"]'); await expect(handle).toBeVisible();
  const box = (await handle.boundingBox())!; await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 20, { steps: 5 }); await page.mouse.up();
  const node = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`); await expect(node).toHaveCSS('width', '140px'); await expect(node).toHaveCSS('height', '60px');
  await page.getByRole('button', { name: 'Copy', exact: true }).click(); await page.getByRole('button', { name: 'Paste', exact: true }).click(); await page.getByRole('button', { name: 'Save status details', exact: true }).click(); await expect(page.getByText('3 layers ·', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Show / hide', exact: true }).click(); await expect(node).toBeHidden();
  await page.getByRole('button', { name: 'Show / hide', exact: true }).click(); await expect(node).toBeVisible();
  await page.getByRole('button', { name: 'Lock / unlock', exact: true }).click(); await expect(page.getByRole('status')).toHaveText('saved');
  await page.getByRole('button', { name: 'Delete', exact: true }).click(); await expect(page.getByRole('alert')).toHaveText('LAYER_LOCKED');
  await page.getByRole('button', { name: 'Lock / unlock', exact: true }).click(); await expect(page.getByRole('status')).toHaveText('saved');
  await page.getByRole('button', { name: 'Delete', exact: true }).click(); await expect(node).toHaveCount(0);
});
test('dragging an imported CSS flow layout reorders without making it absolute', async ({ page, design }) => {
  const document = structuredClone(design.artboard); document.projectData.styles = '.flow{display:flex;flex-direction:row}';
  (document.projectData.pages as { component: { attributes: Record<string, string> } }[])[0]!.component.attributes = { class: 'flow' };
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] });
  await design.open(); await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  const node = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`); const box = (await node.boundingBox())!;
  await expect(node.locator('..')).toHaveCSS('display', 'flex');
  await page.mouse.move(box.x + 10, box.y + 10); await page.mouse.down(); await page.mouse.move(box.x + 160, box.y + 10, { steps: 5 }); await page.mouse.up();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(3);
  await expect(node).toHaveCSS('position', 'static');
  await expect(page.frameLocator('.gjs-frame').locator('.flow > [data-dc-id]').first()).toHaveAttribute('data-dc-id', ids[1]!);
});
test('session undo and redo also cover artboard creation and deletion', async ({ page, design }) => {
  await design.open(); await page.getByRole('button', { name: 'New artboard', exact: true }).click();
  await expect((await taskAction(page, 'Undo'))).toBeEnabled();
  await (await taskAction(page, 'Undo')).click();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).variants[0]!.artboards.length).toBe(2);
  await (await taskAction(page, 'Redo')).click();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).variants[0]!.artboards.length).toBe(3);
});
test('artboard creation requires an explicitly confirmed brief', async ({ page, design }) => {
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'brief.set', brief: { ...confirmedBrief, confirmed: false } }] });
  await design.open(); await expect(page.getByRole('button', { name: 'New artboard', exact: true })).toBeDisabled(); await expect(page.getByRole('button', { name: 'Duplicate artboard', exact: true })).toBeDisabled();
});
test('enters containers and explains why cross-parent grouping is disabled', async ({ page, design }) => {
  await design.open();
  for (const name of ['Layer 1', 'Layer 2']) {
    await page.getByRole('button', { name, exact: true }).click(); await page.getByRole('button', { name: 'Enter container', exact: true }).click(); await page.getByRole('button', { name: 'Add shape', exact: true }).click(); await expect(page.getByRole('status')).toHaveText('saved');
  }
  const shapes = page.getByRole('button', { name: 'div', exact: true }); await expect(shapes).toHaveCount(2);
  await shapes.nth(0).click(); await shapes.nth(1).click({ modifiers: ['Shift'] });
  await expect(page.getByRole('button', { name: 'Group', exact: true })).toBeDisabled(); await expect(page.getByText('SAME_PARENT_REQUIRED', { exact: true })).toBeVisible();
});
test('resizing from the northwest preserves the opposite corner in Free layout', async ({ page, design }) => {
  await design.open(); await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  const handle = page.frameLocator('.gjs-frame').locator('.moveable-control[data-direction="nw"]'); await expect(handle).toBeVisible(); const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down(); await page.mouse.move(box.x + box.width / 2 + 20, box.y + box.height / 2 + 10, { steps: 5 }); await page.mouse.up();
  const node = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`);
  await expect(node).toHaveCSS('width', '80px'); await expect(node).toHaveCSS('left', '20px'); await expect(node).toHaveCSS('top', '10px');
});
test('Fit brings a moved active artboard back into view', async ({ page, design }) => {
  const document = structuredClone(design.artboard); document.projectData.dcCanvas = { x: 4000, y: 2000 };
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] });
  await design.open(); await viewOptions(page); await page.getByRole('button', { name: 'Fit', exact: true }).click();
  const viewport = (await page.locator('.canvas-viewport').boundingBox())!; const artboard = (await page.getByLabel('Move artboard Page', { exact: true }).boundingBox())!;
  expect(artboard.x).toBeGreaterThanOrEqual(viewport.x); expect(artboard.x).toBeLessThan(viewport.x + viewport.width);
  expect(artboard.y).toBeGreaterThanOrEqual(viewport.y); expect(artboard.y).toBeLessThan(viewport.y + viewport.height);
});
test('can create an artboard after deleting the last one', async ({ page, design }) => {
  await design.open();
  for (let index = 0; index < 2; index++) { await page.getByRole('button', { name: 'Delete artboard', exact: true }).click(); await expect(page.getByRole('status')).toHaveText('saved'); }
  await expect(page.locator('.gjs-editor')).toHaveCount(0);
  await page.getByRole('button', { name: 'New artboard', exact: true }).click();
  await expect(page.locator('.gjs-editor')).toHaveCount(1);
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).variants[0]!.artboards.length).toBe(1);
});
