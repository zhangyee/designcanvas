import { test, expect, core } from './fixture.js';
import { board } from '../test/editing-fixture.js';
test('layer limits warn at 1000 and block the 3001st layer', async ({ page, design }) => {
  const setCount = async (count: number) => {
    const manifest = await core.readTask(design.project, design.taskId);
    await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: manifest.taskRevision, operations: [{ type: 'artboard.replace', artboard: { ...board(count), id: design.artboard.id } }] });
  };
  await setCount(999); await design.open(); await expect(page.getByText('PERFORMANCE_WARNING')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add shape', exact: true }).click(); await expect(page.getByText('PERFORMANCE_WARNING')).toBeVisible({ timeout: 15_000 });
  await setCount(3000); await expect(page.getByText('LAYER_LIMIT', { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Add shape', exact: true })).toBeDisabled();
});
