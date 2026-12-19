import { test, expect, core, ids, taskAction, viewOptions, zoomControl } from './fixture.js';
import { rootComponent } from '../src/editor/commands.js';

type Design = { project: core.ProjectContext; taskId: string; artboard: core.ArtboardDocumentV1 };
async function readBoard(design: Design) {
  const manifest = await core.readTask(design.project, design.taskId);
  const ref = manifest.variants.flatMap(variant => variant.artboards).find(board => board.id === design.artboard.id)!;
  return JSON.parse(Buffer.from(await core.getObject(core.openTask(design.project, design.taskId), ref.object)).toString()) as core.ArtboardDocumentV1;
}
async function nested(design: Design) {
  const next = structuredClone(design.artboard);
  const root = rootComponent(next);
  const children = root.components;
  root.components = [{ tagName: 'section', attributes: { 'data-dc-id': ids[2]!, class: 'group' }, components: children ?? [] }];
  next.nodes.push({ id: ids[2]!, hidden: false, locked: false, semanticRole: 'Group' });
  next.projectData.styles = '.group { background-color: rgb(23, 45, 67); border-radius: 12px; color: rgb(66, 77, 88); } body { background-color: rgb(238, 241, 246); border-radius: 8px; }';
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: next }] });
}

test('one nested hierarchy discloses children, reveals canvas selection and keeps board selection coherent', async ({ page, design }) => {
  await nested(design); await design.open({ layersExpanded: false });
  const tree = page.getByRole('tree', { name: 'Artboards and layers' }); await expect(tree).toBeVisible();
  const group = tree.locator(`[data-layer-row="${ids[2]}"]`); const child = tree.locator(`[data-layer-id="${ids[0]}"]`);
  await expect(child).not.toBeVisible();
  await group.getByRole('button', { name: 'Expand Group', exact: true }).click(); await expect(child).toBeVisible();
  await group.getByRole('button', { name: 'Collapse Group', exact: true }).click(); await expect(child).not.toBeVisible();
  await page.frameLocator('.gjs-frame').getByText('Layer 1', { exact: true }).click();
  await expect(child).toBeVisible(); await expect(child).toHaveAttribute('aria-pressed', 'true');
  await tree.getByRole('button', { name: 'Page #1', exact: true }).click();
  await expect(page.getByLabel('Artboard width', { exact: true })).toBeVisible(); await expect(child).toHaveAttribute('aria-pressed', 'false');
});

test('row visibility and lock write exactly once and undo through canonical transactions', async ({ page, design }) => {
  await design.open(); const row = page.locator(`[data-layer-row="${ids[0]}"]`);
  await row.getByRole('button', { name: 'Hide Layer 1', exact: true }).click();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
  expect((await readBoard(design)).nodes[0]?.hidden).toBe(true);
  await (await taskAction(page, 'Undo')).click();
  await expect(row.getByRole('button', { name: 'Hide Layer 1', exact: true })).toBeEnabled();
  await row.getByRole('button', { name: 'Lock Layer 1', exact: true }).click();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(4);
  await expect(row.getByRole('button', { name: 'Unlock Layer 1', exact: true })).toBeEnabled();
  await (await taskAction(page, 'Undo')).click();
  await expect.poll(async () => (await readBoard(design)).nodes[0]?.locked).toBe(false);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(5);
});

test('effective stylesheet and inherited values display read-only and invalid drafts reset', async ({ page, design }) => {
  await nested(design); await design.open();
  await expect(page.getByLabel('Artboard background', { exact: true })).toHaveValue('rgb(238, 241, 246)');
  await expect(page.getByLabel('Artboard radius', { exact: true })).toHaveValue('8px');
  const width = page.getByLabel('Artboard width', { exact: true }); await width.fill('-4'); await width.blur(); await expect(width).toHaveValue('800');
  await page.locator(`[data-layer-id="${ids[2]}"]`).click();
  await expect(page.getByLabel('Background', { exact: true })).toHaveValue('rgb(23, 45, 67)');
  await expect(page.getByLabel('Radius', { exact: true })).toHaveValue('12px');
  const background = page.getByLabel('Background', { exact: true }); await background.fill('not-a-color'); await background.blur(); await expect(background).toHaveValue('rgb(23, 45, 67)');
  await page.locator(`[data-layer-id="${ids[0]}"]`).click(); await expect(page.getByLabel('Text color', { exact: true })).toHaveValue('rgb(66, 77, 88)');
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});

test('rejected size and style commits restore canonical display and a later edit succeeds', async ({ page, design }) => {
  await design.open();
  let rejected = 0;
  await page.route('**/commands', async route => { const body = route.request().postDataJSON(); if (JSON.stringify(body).includes('transaction apply')) { rejected++; await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'TEST_REJECTED', message: 'Intentional property rejection' } }) }); } else await route.continue(); });
  const width = page.getByLabel('Artboard width', { exact: true }); await width.fill('900'); await width.blur(); await expect(width).toHaveValue('800'); await expect(width).toBeEnabled(); await expect.poll(() => rejected).toBe(1);
  const bg = page.getByLabel('Artboard background', { exact: true }); const original = await bg.inputValue(); await bg.fill('#123456'); await bg.blur(); await expect(bg).toHaveValue(original); await expect(bg).toBeEnabled(); await expect.poll(() => rejected).toBe(2);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
  await page.unroute('**/commands'); await width.fill('900'); await width.blur();
  await expect.poll(async () => (await readBoard(design)).width).toBe(900);
});

test('external refresh cancels a typed draft and rapid selection editing stays usable', async ({ page, design }) => {
  await design.open();
  const width = page.getByLabel('Artboard width', { exact: true }); await width.fill('999');
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: { ...design.artboard, width: 820 } }] });
  await expect(width).toHaveValue('820');
  for (let i = 0; i < 4; i++) {
    await page.locator(`[data-layer-id="${ids[i % 2]}"]`).click(); const field = page.getByLabel('Background', { exact: true }); await field.fill(`#11223${i}`); await field.blur();
    await expect(field).toBeEnabled();
    await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(3 + i * 2);
    const current = await readBoard(design);
    await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 3 + i * 2, operations: [{ type: 'artboard.replace', artboard: { ...current, width: 830 + i } }] });
    await expect(page.locator('.gjs-frame')).toHaveCSS('width', `${830 + i}px`);
    await expect(field).toBeEnabled();
  }
  await expect(page.getByRole('alert')).toHaveCount(0); await expect(page.locator('.gjs-editor')).toHaveCount(1);
});

test('selected editor places Play and panel beside the accessible percent, with secondary actions in menus', async ({ page, design }) => {
  await page.setViewportSize({ width: 1097, height: 850 }); await design.open();
  const zoom = await zoomControl(page); await zoom.fill('90'); await zoom.press('Enter'); await page.keyboard.press('Escape');
  const controls = page.getByLabel('Canvas view controls', { exact: true });
  await expect(controls.getByRole('button', { name: 'Zoom: 90%', exact: true })).toBeVisible();
  await expect(controls.getByRole('button', { name: 'Preview prototype', exact: true })).toBeVisible();
  await expect(controls.getByRole('button', { name: 'Properties', exact: true })).toBeVisible();
  const capsuleButtons = page.locator('.studio-title-capsule').getByRole('button');
  const expectedControls = ['Task menu', 'Design version Unversioned', 'Undo', 'Redo', 'Select', 'Hand', 'Text tool', 'Artboard tool', 'Note tool', 'Comments'];
  await expect.poll(() => capsuleButtons.evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))).toEqual(expectedControls);
  for (const name of expectedControls) await expect(page.locator('.studio-title-capsule').getByRole('button', { name, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Task menu' }).click(); await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeVisible(); await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeVisible(); await page.keyboard.press('Escape');
  await controls.getByRole('button', { name: 'Preview prototype' }).click(); await expect(page.getByRole('dialog', { name: 'Prototype preview' })).toHaveAttribute('data-mode', 'fullscreen'); await page.keyboard.press('Escape'); await expect(controls.getByRole('button', { name: 'Preview prototype' })).toBeFocused();
  await viewOptions(page); await page.getByLabel('Canvas theme', { exact: true }).selectOption('light');
  await expect(page.locator('.studio-shell')).toHaveCSS('color-scheme', 'light'); await expect(page.locator('.gjs-frame')).toHaveCSS('color-scheme', 'normal');
  await page.getByLabel('Canvas theme', { exact: true }).selectOption('dark'); await expect(page.locator('.studio-shell')).toHaveCSS('color-scheme', 'dark'); await expect(page.locator('.gjs-frame')).toHaveCSS('color-scheme', 'normal');
});

test('clearing a layer override reveals current CSS after refresh and rejected layer edits restore it', async ({ page, design }) => {
  await nested(design); await design.open(); await page.locator(`[data-layer-id="${ids[2]}"]`).click();
  const radius = page.getByLabel('Radius', { exact: true }); await expect(radius).toHaveValue('12px');
  await radius.fill('20px'); await radius.blur(); await expect(radius).toHaveValue('20px'); await expect(radius).toBeEnabled();
  await radius.fill(''); await radius.blur(); await expect(radius).toHaveValue('12px');
  let rejected = 0;
  await page.route('**/commands', async route => { if (route.request().postDataJSON().command === 'transaction apply') { rejected++; await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Intentional layer rejection' } }) }); } else await route.continue(); });
  await radius.fill('32px'); await radius.blur(); await expect.poll(() => rejected).toBe(1); await expect(radius).toBeEnabled(); await expect(radius).toHaveValue('12px');
  await page.unroute('**/commands');
  const next = await readBoard(design); next.projectData.styles = String(next.projectData.styles).replace('12px', '16px');
  const manifest = await core.readTask(design.project, design.taskId);
  await radius.fill('999px');
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: manifest.taskRevision, operations: [{ type: 'artboard.replace', artboard: next }] });
  await expect(radius).toHaveValue('16px'); await radius.blur();
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(manifest.taskRevision + 1);
});

test('external reparenting reveals a retained selected child without undoing unrelated manual disclosure', async ({ page, design }) => {
  const next = structuredClone(design.artboard); const root = rootComponent(next);
  const children = root.components as core.JsonValue[]; const other = crypto.randomUUID();
  root.components = [
    { tagName: 'section', attributes: { 'data-dc-id': ids[2]! }, components: [children[0]!] },
    { tagName: 'section', attributes: { 'data-dc-id': other }, components: [children[1]!] },
  ];
  next.nodes.push({ id: ids[2]!, hidden: false, locked: false, semanticRole: 'Container A' }, { id: other, hidden: false, locked: false, semanticRole: 'Container B' });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: next }] });
  await design.open({ layersExpanded: false });
  const row = page.locator(`[data-layer-id="${ids[0]}"]`);
  await expect(page.getByRole('button', { name: 'Expand Container A', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Expand Container B', exact: true })).toBeVisible();
  await page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`).click();
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  const current = await readBoard(design);
  const groups = rootComponent(current).components as { components: core.JsonValue[] }[];
  groups[1]!.components.push(...groups[0]!.components); groups[0]!.components = [];
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 2, operations: [{ type: 'artboard.replace', artboard: current }] });
  await expect(page.frameLocator('.gjs-frame').locator(`[data-dc-id="${other}"] > [data-dc-id="${ids[0]}"]`)).toBeVisible();
  await expect(row).toBeVisible(); await expect(row).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Text content', { exact: true })).toHaveValue('Layer 1');
  await page.getByRole('button', { name: 'Collapse Container B', exact: true }).click(); await expect(row).not.toBeVisible();
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 3, operations: [{ type: 'node.patch', artboardId: next.id, nodeId: ids[1]!, path: ['style', 'color'], value: 'red' }] });
  await expect(page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[1]}"]`)).toHaveCSS('color', 'rgb(255, 0, 0)');
  await expect(page.getByRole('button', { name: 'Expand Container B', exact: true })).toBeVisible(); await expect(row).not.toBeVisible();
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(4);
});
