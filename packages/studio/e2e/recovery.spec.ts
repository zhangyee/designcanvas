import { test, expect, core, ids } from './fixture.js';
test('remote edits refresh active canonical state and changed inactive projections', async ({ page, design }) => {
  await design.open();
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'node.patch', artboardId: design.artboard.id, nodeId: ids[0]!, path: ['style', 'color'], value: 'rgb(255, 0, 0)' }] });
  await expect(page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`)).toHaveCSS('color', 'rgb(255, 0, 0)');
  await expect(page.locator('.gjs-editor')).toHaveCount(1);
});
test('queues remote edits during a gesture and exposes same-property conflict without overwriting', async ({ page, design }) => {
  await design.open(); await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  const node = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`); const box = (await node.boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + 10); await page.mouse.down(); await page.mouse.move(box.x + 40, box.y + 10, { steps: 5 });
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'node.patch', artboardId: design.artboard.id, nodeId: ids[0]!, path: ['style', 'left'], value: '90px' }] });
  await page.mouse.up(); await expect(page.getByRole('status')).toHaveText('conflict');
  await expect(node).toHaveCSS('left', '90px');
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});
test('preserves safe concurrent property edits and never offers an undo that erases remote work', async ({ page, design }) => {
  await design.open(); await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  const node = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`); const box = (await node.boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + 10); await page.mouse.down(); await page.mouse.move(box.x + 50, box.y + 10, { steps: 5 });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'node.patch', artboardId: design.artboard.id, nodeId: ids[0]!, path: ['style', 'color'], value: 'red' }] });
  await page.mouse.up(); await expect(node).toHaveCSS('left', '40px'); await expect(node).toHaveCSS('color', 'rgb(255, 0, 0)');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});
test('refreshes only changed inactive projections and retains the active editor', async ({ page, design }) => {
  await design.open(); const manifest = await core.readTask(design.project, design.taskId); const second = manifest.variants[0]!.artboards[1]!;
  const editor = await page.locator('.gjs-editor').elementHandle();
  const preview = page.getByTitle('Preview: Second'); await expect(preview).toBeAttached(); const before = await preview.getAttribute('src');
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'node.patch', artboardId: second.id, nodeId: ids[0]!, path: ['style', 'color'], value: 'red' }] });
  await expect(preview).not.toHaveAttribute('src', before!); expect(await editor!.evaluate(element => element.isConnected)).toBe(true);
});
test('shows offline and reconciles the revision gap after reconnecting', async ({ page, context, design }) => {
  await design.open(); await context.setOffline(true); await expect(page.getByRole('status')).toHaveText('offline');
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'node.patch', artboardId: design.artboard.id, nodeId: ids[0]!, path: ['style', 'color'], value: 'red' }] });
  await context.setOffline(false);
  await expect(page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`)).toHaveCSS('color', 'rgb(255, 0, 0)', { timeout: 15000 }); await expect(page.getByRole('status')).toHaveText('saved');
});
