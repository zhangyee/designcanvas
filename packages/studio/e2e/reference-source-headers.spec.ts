import { board } from '../test/editing-fixture.js';
import { taskAction, zoomControl, viewOptions, test, expect, core, confirmedBrief } from './fixture.js';
const revision = async (design: { project: core.ProjectContext; taskId: string }) => (await core.readTask(design.project, design.taskId)).taskRevision;
test('compact overview has quiet selection, working hand tool and reachable view actions', async ({ page, design }) => {
  await page.setViewportSize({ width: 1097, height: 800 }); await design.open({ properties: false, view: 'initial' });
  await expect(page.locator('.dc-selection')).toHaveCount(0);
  for (const width of [1097, 650]) {
    await page.setViewportSize({ width, height: 800 });
    const left = await page.locator('.studio-title-capsule').boundingBox(); const right = await page.locator('.canvas-tools').boundingBox();
    expect(left!.height).toBeLessThanOrEqual(32); expect(right!.height).toBeLessThanOrEqual(32); expect(left!.x + left!.width).toBeLessThan(right!.x);
    for (const name of ['Task menu', 'Undo', 'Redo', 'Select', 'Hand', 'Comments']) {
      const action = page.locator('.studio-title-capsule').getByRole('button', { name, exact: true });
      await expect(action).toBeVisible(); await expect(action).toBeInViewport();
    }
  }
  await page.getByRole('button', { name: /^Zoom: \d+%$/ }).click(); await expect(page.getByRole('button', { name: 'Fit all', exact: true })).toBeVisible(); await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: /^Zoom: \d+%$/ })).toBeFocused();
  await page.getByRole('button', { name: 'Hand', exact: true }).click();
  for (const card of await page.locator('.dc-card').all()) {
    const box = await card.boundingBox(); const before = await page.locator('.canvas-world').getAttribute('style');
    await page.mouse.move(box!.x + 40, box!.y + 40); await page.mouse.down(); await page.mouse.move(box!.x + 65, box!.y + 55); await page.mouse.up();
    expect(await page.locator('.canvas-world').getAttribute('style')).not.toBe(before);
  }
  await expect(page.locator('.dc-selection')).toHaveCount(0); expect(await revision(design)).toBe(1);
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  const active = page.locator('iframe.gjs-frame'); await active.evaluate(el => el.setAttribute('data-identity', 'retained'));
  await page.locator('.canvas-artboard').first().click({ position: { x: 10, y: 10 } }); await expect(page.locator('.dc-selection')).toHaveCount(1);
  await page.locator('.canvas-viewport').click({ position: { x: 10, y: 300 } }); await expect(page.locator('.dc-selection')).toHaveCount(0); await expect(page.locator('iframe[data-identity=retained]')).toHaveCount(1);
});
test('inline labels and task name commit once, cancel cleanly and support undo redo', async ({ page, design }) => {
  await design.open({ properties: false });
  const label = page.getByRole('textbox', { name: 'Artboard title Page', exact: true });
  await label.fill('  Renamed  '); await label.press('Enter'); await expect.poll(() => revision(design)).toBe(2);
  const renamed = page.getByRole('textbox', { name: 'Artboard title Renamed', exact: true });
  await renamed.fill('Cancelled'); await renamed.press('Escape'); await expect(renamed).toHaveText('Renamed'); expect(await revision(design)).toBe(2);
  await renamed.fill('  Renamed  '); await renamed.press('Tab'); expect(await revision(design)).toBe(2);
  const task = page.getByRole('textbox', { name: 'Task title', exact: true }); await task.fill('New task'); await task.press('Enter'); await expect.poll(() => revision(design)).toBe(3);
  await page.getByRole('button', { name: 'Undo', exact: true }).click(); await expect.poll(async () => (await core.readTask(design.project, design.taskId)).name).toBe('Editing test');
  await page.getByRole('button', { name: 'Redo', exact: true }).click(); await expect.poll(async () => (await core.readTask(design.project, design.taskId)).name).toBe('New task');
  await page.getByRole('button', { name: 'Task menu' }).click();
  const menuName = page.getByRole('textbox', { name: 'Task name', exact: true }); await menuName.fill('Cancelled menu title'); await menuName.press('Escape'); await expect(menuName).toHaveText('New task');
  await menuName.fill('Menu rename'); await menuName.press('Enter'); await expect.poll(() => revision(design)).toBe(6); await expect(task).toHaveText('Menu rename');
});
test('grip reorders row with one write; title and cancelled drag never write; Properties retains deletion and undo', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' });
  const first = page.locator('[data-dc-artboard]').first(); const second = page.locator('[data-dc-artboard]').nth(1); const id = await first.getAttribute('data-dc-artboard');
  const a = await first.boundingBox(); const b = await second.boundingBox();
  const label = page.getByRole('textbox', { name: 'Artboard title Page', exact: true }); const title = await label.boundingBox();
  await page.mouse.move(title!.x + 5, title!.y + 5); await page.mouse.down(); await page.mouse.move(title!.x + 30, title!.y + 5); await page.mouse.up(); expect(await revision(design)).toBe(1);
  const grip = first.getByRole('button', { name: 'Move artboard Page' });
  await grip.dispatchEvent('pointerdown', { button: 0, pointerId: 1, clientX: a!.x, clientY: a!.y }); await grip.dispatchEvent('pointermove', { pointerId: 1, clientX: b!.x, clientY: a!.y }); await grip.dispatchEvent('pointercancel', { pointerId: 1 }); expect(await revision(design)).toBe(1);
  await expect(grip).toBeEnabled(); await expect(first).not.toHaveClass(/dc-dragging/);
  await expect.poll(async () => (await first.boundingBox())!.x).toBeCloseTo(a!.x, 3);
  const g = await grip.boundingBox(); await page.mouse.move(g!.x + 5, g!.y + 5); await page.mouse.down(); await page.mouse.up(); expect(await revision(design)).toBe(1);
  await page.mouse.down(); await page.mouse.move(g!.x + 5 + b!.x - a!.x, g!.y + 5, { steps: 5 });
  await expect.poll(async () => (await second.boundingBox())!.x).toBeCloseTo(a!.x, 1); expect(await revision(design)).toBe(1); await page.mouse.up();
  await expect.poll(() => revision(design)).toBe(2); expect((await core.readTask(design.project, design.taskId)).variants[0]!.artboards[1]!.id).toBe(id);
  await (await taskAction(page, 'Undo')).click(); await expect.poll(() => revision(design)).toBe(3); expect((await core.readTask(design.project, design.taskId)).variants[0]!.artboards[0]!.id).toBe(id);
  await (await taskAction(page, 'Properties')).click(); await page.getByText('Artboard actions', { exact: true }).click();
  await expect(page.getByRole('button', { name: 'Delete artboard', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Delete artboard', exact: true }).click();
  await expect.poll(() => revision(design)).toBe(4); expect((await core.readTask(design.project, design.taskId)).variants[0]!.artboards.map(board => board.id)).not.toContain(id);
  await (await taskAction(page, 'Undo')).click(); await expect.poll(() => revision(design)).toBe(5); expect((await core.readTask(design.project, design.taskId)).variants[0]!.artboards[0]!.id).toBe(id);
});
test('Hand preserves selected layer while panning active and passive boards and Select restores editing', async ({ page, design }) => {
  await design.open(); await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  await page.getByRole('button', { name: 'Hand', exact: true }).click();
  const card = await page.locator('.dc-card').first().boundingBox();
  await page.mouse.move(card!.x + 200, card!.y + 200); await page.mouse.down(); await page.mouse.move(card!.x + 220, card!.y + 210); await page.mouse.up();
  await expect(page.getByRole('button', { name: 'Layer 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.dc-selection')).toHaveCount(1); expect(await revision(design)).toBe(1);
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Layer 1', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Text content', { exact: true }).fill('Still editable'); await page.getByLabel('Text content', { exact: true }).press('Tab');
  await expect.poll(() => revision(design)).toBe(2); await expect(page.frameLocator('.gjs-frame').getByText('Still editable', { exact: true })).toBeVisible();
});
test('whole zoom readout opens source radio presets and numeric entry inside the popover', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' });
  const zoom = page.getByRole('button', { name: /^Zoom: \d+%$/ });
  await expect(zoom).toHaveText(/\d+%/); await expect(page.getByRole('spinbutton', { name: 'Canvas zoom percent' })).toHaveCount(0);
  await zoom.click(); await page.getByRole('radio', { name: '75%', exact: true }).click(); await expect(zoom).toHaveText('75%');
  await expect(page.getByRole('radio', { name: '75%', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('spinbutton', { name: 'Canvas zoom percent' }).fill('34'); await page.getByRole('spinbutton', { name: 'Canvas zoom percent' }).press('Enter'); await expect(zoom).toHaveText('34%');
  await page.keyboard.press('Escape'); await expect(zoom).toBeFocused(); expect(await revision(design)).toBe(1);
});
test('source headers keep SVG dimensions, hide tiny labels and render overview and selected editing', async ({ page, design }, testInfo) => {
  await page.setViewportSize({ width: 1097, height: 850 });
  const task = await core.readTask(design.project, design.taskId);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.create', variantId: task.variants[0]!.id, artboard: { ...board(), name: 'Third' } }, { type: 'brief.set', brief: { ...confirmedBrief, contentAssumptions: ['Synthetic layout for source chrome comparison.'] } }] });
  await design.open({ properties: false, view: 'initial' });
  const zoom = await zoomControl(page); await zoom.fill('34'); await zoom.press('Enter'); await page.keyboard.press('Escape');
  await expect(page.locator('.dc-selection')).toHaveCount(0);
  for (const grip of await page.locator('.dc-grip svg').all()) { await expect(grip).toHaveAttribute('width', '9'); await expect(grip).toHaveAttribute('height', '13'); await expect(grip.locator('circle')).toHaveCount(6); }
  await page.locator('.canvas-viewport').click({ position: { x: 10, y: 100 } });
  await expect(page.getByRole('button', { name: /^Zoom: \d+%$/ })).not.toBeFocused();
  await page.screenshot({ path: testInfo.outputPath('overview-34.png') });
  await page.locator('.canvas-artboard').nth(1).locator('.dc-card').click({ position: { x: 100, y: 100 } });
  await viewOptions(page); await page.getByLabel('Canvas theme', { exact: true }).selectOption('light'); await page.getByRole('button', { name: 'Fit', exact: true }).click(); await page.keyboard.press('Escape');
  const actions = page.locator('.canvas-artboard').nth(1).locator('.dc-btns > button');
  expect(await actions.evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))).toEqual(['Focus Second', 'Export Second']);
  await expect(page.getByRole('button', { name: 'Focus Second', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Focus Second', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Prototype preview' })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('selected-focus.png') });
  await page.keyboard.press('Escape'); await viewOptions(page); await zoom.fill('10'); await zoom.press('Enter'); await page.keyboard.press('Escape');
  await expect(page.locator('.dc-labeltext').first()).toBeHidden(); expect(await revision(design)).toBe(2);
});
test('mixed-width row previews use final 48px gaps while saved placements stay fixed', async ({ page, design }) => {
  const task = await core.readTask(design.project, design.taskId); const secondRef = task.variants[0]!.artboards[1]!;
  const second = core.ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await core.getObject(core.openTask(design.project, design.taskId), secondRef.object)).toString()));
  const placed = { ...board(), name: 'Placed', width: 640, projectData: { ...board().projectData, dcCanvas: { x: 1800, y: 80 } } };
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: { ...second, width: 720 } }, { type: 'artboard.create', variantId: task.variants[0]!.id, artboard: placed }] });
  await design.open({ properties: false, view: 'initial' });
  const first = page.locator(`[data-dc-artboard="${design.artboard.id}"]`); const secondCard = page.locator(`[data-dc-artboard="${second.id}"]`); const saved = page.locator(`[data-dc-artboard="${placed.id}"]`);
  const a = (await first.boundingBox())!; const b = (await secondCard.boundingBox())!; const fixed = (await saved.boundingBox())!; const scale = a.width / 800;
  const grip = (await page.getByRole('button', { name: 'Move artboard Second', exact: true }).boundingBox())!;
  await page.mouse.move(grip.x + 5, grip.y + 5); await page.mouse.down(); await page.mouse.move(grip.x + 5 + a.x - b.x, grip.y + 5, { steps: 5 });
  await expect.poll(async () => (await first.boundingBox())!.x).toBeCloseTo(a.x + (720 + 48) * scale, 0); expect(await revision(design)).toBe(2); await page.mouse.up(); await expect.poll(() => revision(design)).toBe(3);
  await expect.poll(async () => (await first.boundingBox())!.x).toBeCloseTo(a.x + (720 + 48) * scale, 0);
  await expect(secondCard).toHaveCSS('transform', 'none');
  // Move the default board past an explicitly placed peer: that peer never previews into a row slot.
  const movedGrip = (await page.getByRole('button', { name: 'Move artboard Second', exact: true }).boundingBox())!;
  await page.mouse.move(movedGrip.x + 5, movedGrip.y + 5); await page.mouse.down(); await page.mouse.move(movedGrip.x + 5 + fixed.x - a.x, movedGrip.y + 5, { steps: 5 });
  await expect(secondCard).toHaveClass(/dc-dragging/); await expect.poll(async () => (await saved.boundingBox())!.x).toBeCloseTo(fixed.x, 0); expect(await revision(design)).toBe(3);
  await page.getByRole('button', { name: 'Move artboard Second', exact: true }).dispatchEvent('pointercancel', { pointerId: 1 }); await page.mouse.up(); expect(await revision(design)).toBe(3);
});
test('an empty dcCanvas object retains ordinary row reorder rather than becoming a free placement', async ({ page, design }) => {
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: { ...design.artboard, projectData: { ...design.artboard.projectData, dcCanvas: {} } } }] });
  await design.open({ properties: false, view: 'initial' }); const first = (await page.locator('.dc-card').first().boundingBox())!; const second = (await page.locator('.dc-card').nth(1).boundingBox())!; const grip = (await page.getByRole('button', { name: 'Move artboard Page', exact: true }).boundingBox())!;
  await page.mouse.move(grip.x + 5, grip.y + 5); await page.mouse.down(); await page.mouse.move(grip.x + 5 + second.x - first.x, grip.y + 5, { steps: 5 }); await page.mouse.up();
  await expect.poll(() => revision(design)).toBe(3); expect((await core.readTask(design.project, design.taskId)).variants[0]!.artboards[1]!.id).toBe(design.artboard.id);
});
test('dragging between wrapped rows reorders only the matching functional group', async ({ page, design }) => {
  const task = await core.readTask(design.project, design.taskId);
  const variant = task.variants[0]!;
  const secondRef = variant.artboards[1]!;
  const second = core.ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await core.getObject(core.openTask(design.project, design.taskId), secondRef.object)).toString()));
  const first = { ...design.artboard, projectData: { ...design.artboard.projectData, dcCanvas: { group: 'Users' } } };
  const wrapped = Array.from({ length: 4 }, (_, index) => {
    const artboard = { ...board(), name: `Users ${index + 2}` };
    return { ...artboard, projectData: { ...artboard.projectData, dcCanvas: { group: 'Users' } } };
  });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [
    { type: 'artboard.replace', artboard: first },
    { type: 'artboard.replace', artboard: { ...second, projectData: { ...second.projectData, dcCanvas: { group: 'Workspaces' } } } },
    ...wrapped.map(artboard => ({ type: 'artboard.create' as const, variantId: variant.id, artboard })),
  ] });
  await design.open({ properties: false, view: 'initial' });
  const frame = (id: string) => page.locator(`[data-dc-artboard="${id}"]`);
  const start = (await frame(first.id).boundingBox())!;
  const last = (await frame(wrapped[3]!.id).boundingBox())!;
  const other = (await frame(second.id).boundingBox())!;
  expect(last.x).toBeCloseTo(start.x, 0);
  expect(last.y).toBeGreaterThan(start.y + start.height);
  expect(other.y).toBeGreaterThan(last.y + last.height);
  const grip = (await page.getByRole('button', { name: 'Move artboard Page', exact: true }).boundingBox())!;
  await page.mouse.move(grip.x + 5, grip.y + 5);
  await page.mouse.down();
  await page.mouse.move(grip.x + 5, grip.y + 5 + last.y - start.y, { steps: 5 });
  await expect.poll(async () => (await frame(first.id).boundingBox())!.y).toBeCloseTo(last.y, 0);
  expect(await revision(design)).toBe(2);
  await page.mouse.up();
  await expect.poll(() => revision(design)).toBe(3);
  await expect(frame(first.id)).toHaveCSS('transform', 'none');
  expect((await core.readTask(design.project, design.taskId)).variants[0]!.artboards.map(artboard => artboard.id)).toEqual([
    wrapped[0]!.id, second.id, wrapped[1]!.id, wrapped[2]!.id, wrapped[3]!.id, first.id,
  ]);
  expect((await frame(first.id).boundingBox())!.y).toBeCloseTo(last.y, 0);
  expect((await frame(second.id).boundingBox())!.y).toBeCloseTo(other.y, 0);
});
test('an external artboard deletion invalidates reorder targets before a held grip moves', async ({ page, design }) => {
  const task = await core.readTask(design.project, design.taskId);
  const variant = task.variants[0]!;
  const third = { ...board(), name: 'Third' };
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.create', variantId: variant.id, artboard: third }] });
  await design.open({ properties: false, view: 'initial' });
  const grip = page.getByRole('button', { name: 'Move artboard Page', exact: true });
  const obsolete = page.getByRole('button', { name: 'Move artboard Second', exact: true });
  const start = (await grip.boundingBox())!;
  const target = (await obsolete.boundingBox())!;
  const errors: Error[] = [];
  page.on('pageerror', error => errors.push(error));
  let submissions = 0;
  page.on('request', request => { if (request.url().endsWith('/commands') && request.postDataJSON()?.command === 'transaction apply') submissions++; });
  await page.mouse.move(start.x + 5, start.y + 5);
  await page.mouse.down();
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 2, operations: [{ type: 'artboard.delete', artboardId: variant.artboards[1]!.id }] });
  await expect(obsolete).toHaveCount(0);
  await expect(grip).toBeEnabled();
  await page.mouse.move(target.x + 5, target.y + 5, { steps: 5 });
  await page.mouse.up();
  expect(errors).toEqual([]);
  expect(submissions).toBe(0);
  expect((await core.readTask(design.project, design.taskId)).variants[0]!.artboards.map(artboard => artboard.id)).toEqual([design.artboard.id, third.id]);
});
test('row reorder keeps actual layer selection and manipulation alive through edit and Undo', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' });
  const active = page.locator(`[data-dc-artboard="${design.artboard.id}"]`);
  const first = (await active.boundingBox())!; const second = (await page.locator('.canvas-artboard').nth(1).boundingBox())!;
  const grip = (await page.getByRole('button', { name: 'Move artboard Page', exact: true }).boundingBox())!;
  await page.mouse.move(grip.x + 5, grip.y + 5); await page.mouse.down(); await page.mouse.move(grip.x + 5 + second.x - first.x, grip.y + 5, { steps: 5 }); await page.mouse.up();
  await expect.poll(() => revision(design)).toBe(2); expect((await core.readTask(design.project, design.taskId)).variants[0]!.artboards[1]!.id).toBe(design.artboard.id);
  await expect(active).toHaveCSS('transform', 'none');
  const node = active.frameLocator('.gjs-frame').getByText('Layer 1', { exact: true });
  const handles = active.frameLocator('.gjs-frame').locator('.moveable-control[data-direction="se"]');
  await node.click(); await expect(handles).toBeVisible(); await expect(page.getByLabel('Text content', { exact: true })).toHaveValue('Layer 1');
  const dragNode = async () => { const box = (await node.boundingBox())!; await page.mouse.move(box.x + 10, box.y + 10); await page.mouse.down(); await page.mouse.move(box.x + 50, box.y + 22, { steps: 8 }); await page.mouse.up(); };
  await dragNode(); await expect.poll(() => revision(design)).toBe(3); await expect(handles).toBeVisible();
  await expect.poll(() => node.evaluate(element => parseFloat((element as HTMLElement).style.left))).toBeGreaterThan(30);
  await page.getByLabel('Text content', { exact: true }).fill('Edited after reorder'); await page.getByLabel('Text content', { exact: true }).press('Tab'); await expect.poll(() => revision(design)).toBe(4);
  await expect(active.frameLocator('.gjs-frame').getByText('Edited after reorder', { exact: true })).toBeVisible();
  await (await taskAction(page, 'Undo')).click(); await expect.poll(() => revision(design)).toBe(5); await expect(node).toBeVisible();
  await (await taskAction(page, 'Undo')).click(); await expect.poll(() => revision(design)).toBe(6); await expect(node).toHaveCSS('left', '0px');
  await (await taskAction(page, 'Undo')).click(); await expect.poll(() => revision(design)).toBe(7); expect((await core.readTask(design.project, design.taskId)).variants[0]!.artboards[0]!.id).toBe(design.artboard.id);
  await node.click(); await expect(handles).toBeVisible(); await dragNode(); await expect.poll(() => revision(design)).toBe(8);
  await expect(handles).toBeVisible(); await expect(page.locator('.gjs-editor')).toHaveCount(1);
});
