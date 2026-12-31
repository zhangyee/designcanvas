import { test, expect, core } from './fixture.js';
import { board } from '../test/editing-fixture.js';

test.describe.configure({ timeout: 90_000 });

async function seedLayers(project: core.ProjectContext, taskId: string, artboardId: string, count: number) {
  const manifest = await core.readTask(project, taskId);
  await core.applyTransaction(project, {
    schemaVersion: 1,
    taskId,
    baseTaskRevision: manifest.taskRevision,
    operations: [{ type: 'artboard.replace', artboard: { ...board(count), id: artboardId } }],
  });
}

test('shows a performance warning when the 1000th layer is added', async ({ page, design }) => {
  await seedLayers(design.project, design.taskId, design.artboard.id, 999);
  await design.open({ view: 'initial', layersExpanded: false, editorTimeout: 30_000 });
  await expect(page.getByText('PERFORMANCE_WARNING')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add shape', exact: true }).click();
  await expect(page.getByText('PERFORMANCE_WARNING')).toBeVisible({ timeout: 20_000 });
});

test('blocks adding a layer when the artboard already has 3000 layers', async ({ page, design }) => {
  await seedLayers(design.project, design.taskId, design.artboard.id, 3000);
  await design.open({ view: 'initial', layersExpanded: false, editorTimeout: 30_000 });
  await expect(page.getByText('LAYER_LIMIT', { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('button', { name: 'Add shape', exact: true })).toBeDisabled();
});
