import { core, expect, ids, test } from './fixture.js';

test('activating an artboard preserves stylesheet shorthands that use custom properties', async ({ page, design }) => {
  const task = await core.readTask(design.project, design.taskId);
  const second = task.variants[0]!.artboards[1]!;
  const styles = `
    :root { --paper: rgb(244, 237, 221); --ink: rgb(69, 43, 29); --offset: 4px; }
    [data-dc-id="${ids[0]}"] { background: var(--paper) !important; }
    [data-dc-id="${ids[0]}"] { background-color: red; }
    @media (min-width: 500px) {
      [data-dc-id="${ids[0]}"] {
        border: 2px solid var(--ink);
        border-left-width: 5px;
        margin-left: 2px !important;
        margin: var(--offset) !important;
        margin-left: 20px;
      }
    }
  `;
  await core.applyTransaction(design.project, {
    schemaVersion: 1,
    taskId: design.taskId,
    baseTaskRevision: 1,
    operations: [{ type: 'artboard.replace', artboard: { ...design.artboard, id: second.id, name: second.name, projectData: { ...design.artboard.projectData, styles } } }],
  });
  await design.open({ properties: false, view: 'initial' });
  const board = page.locator(`[data-dc-artboard="${second.id}"]`);
  const layer = `[data-dc-id="${ids[0]}"]`;
  const passive = board.frameLocator('iframe[title="Preview: Second"]').locator(layer);
  await expect(passive).toHaveCSS('background-color', 'rgb(244, 237, 221)');
  await expect(passive).toHaveCSS('border-top-color', 'rgb(69, 43, 29)');
  await expect(passive).toHaveCSS('border-left-width', '5px');
  await expect(passive).toHaveCSS('margin-left', '4px');

  await page.getByRole('button', { name: 'Edit Second', exact: true }).click();
  const active = board.frameLocator('.gjs-frame').locator(layer);
  await expect(active).toHaveCSS('background-color', 'rgb(244, 237, 221)');
  await expect(active).toHaveCSS('border-top-color', 'rgb(69, 43, 29)');
  await expect(active).toHaveCSS('border-left-width', '5px');
  await expect(active).toHaveCSS('margin-left', '4px');

  await page.getByRole('button', { name: 'Edit Page', exact: true }).click();
  await expect(passive).toHaveCSS('background-color', 'rgb(244, 237, 221)');
  const saved = await core.readTask(design.project, design.taskId);
  expect(saved.taskRevision).toBe(2);
  const ref = saved.variants[0]!.artboards[1]!;
  const bytes = await core.getObject(core.openTask(design.project, design.taskId), ref.object);
  const savedSecond = core.ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(bytes).toString()));
  expect(savedSecond.projectData.styles).toBe(styles);
});
