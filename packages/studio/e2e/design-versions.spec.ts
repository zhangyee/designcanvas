import { core, expect, taskAction, test } from './fixture.js';

test('the canvas label tracks saved versions, drafts, and a restored version', async ({ page, design }) => {
  const { project, taskId } = design;
  const readTask = () => core.readTask(project, taskId);
  const versionButton = page.locator('.studio-title-capsule').getByRole('button', { name: /^Design version / });
  const artboards = page.locator('.canvas-artboard');

  await design.open({ properties: false, view: 'initial' });
  await expect(versionButton).toHaveText('Unversioned');
  await expect(artboards).toHaveCount(2);

  const initial = await readTask();
  await core.createSnapshot(project, taskId, 'First delivery', initial.taskRevision, 'canvas');
  await expect(versionButton).toHaveText('v1.0.0');

  const saved = await readTask();
  await core.createSnapshot(project, taskId, 'Before add', saved.taskRevision);
  const backedUp = await readTask();
  await core.applyTransaction(project, {
    schemaVersion: 1,
    taskId,
    baseTaskRevision: backedUp.taskRevision,
    operations: [{
      type: 'artboard.create',
      variantId: initial.variants[0]!.id,
      artboard: { ...design.artboard, id: crypto.randomUUID(), name: 'Third' },
    }],
  });
  await expect(versionButton).toHaveText('v1.0.0 · Draft');
  await expect(artboards).toHaveCount(3);

  await page.setViewportSize({ width: 650, height: 850 });
  await (await taskAction(page, 'Properties')).click();
  await expect(page.getByRole('complementary', { name: 'Design properties' })).toBeVisible();
  await expect.poll(() => versionButton.locator('span').evaluate(label => label.clientWidth >= label.scrollWidth)).toBe(true);
  const capsule = (await page.locator('.studio-title-capsule').boundingBox())!;
  const comments = (await page.getByRole('button', { name: 'Comments', exact: true }).boundingBox())!;
  expect(comments.x + comments.width).toBeLessThanOrEqual(capsule.x + capsule.width);
  await page.getByRole('button', { name: 'Close properties' }).click();

  const draft = await readTask();
  await core.createSnapshot(project, taskId, 'Add a third artboard', draft.taskRevision, 'artboard');
  await expect(versionButton).toHaveText('v1.1.0');
  await versionButton.click();

  const dialog = page.getByRole('dialog', { name: 'Design versions' });
  const history = dialog.getByRole('region', { name: 'Version history' });
  const savedVersion = (version: string) => history.getByRole('listitem').filter({
    has: page.getByRole('button', { name: `Restore ${version}`, exact: true }),
  });
  const latest = savedVersion('v1.1.0');
  const original = savedVersion('v1.0.0');
  await expect(history.getByRole('listitem').first()).toContainText('v1.1.0');
  await expect(latest).toContainText('Add a third artboard');
  await expect(latest).toContainText('3 artboards');
  await expect(latest).toContainText('Current canvas');
  await expect(original).toContainText('2 artboards');
  await expect(dialog.getByRole('region', { name: 'Snapshots' }).getByRole('button', { name: 'Restore Before add' })).toBeVisible();

  await original.getByRole('button', { name: 'Restore v1.0.0' }).click();
  await expect(versionButton).toHaveText('v1.0.0');
  await expect(artboards).toHaveCount(2);
  await expect(original).toContainText('Current canvas');
  await expect(latest).not.toContainText('Current canvas');
  await page.keyboard.press('Escape');
  await expect(versionButton).toBeFocused();
});
