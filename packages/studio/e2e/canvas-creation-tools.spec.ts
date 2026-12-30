import { test, expect, core, zoomControl } from './fixture.js';

// Owned synthetic tasks; assertions read the real transaction engine's manifest.
async function create(page: import('@playwright/test').Page, kind: 'Text' | 'Note', text: string, x = 950, y = 850) {
  await page.getByRole('button', { name: `${kind} tool`, exact: true }).click();
  await page.mouse.click(x, y);
  const editor = page.getByRole('textbox', { name: 'Canvas item text', exact: true });
  await expect(editor).toBeFocused(); await editor.fill(text); await editor.press('Control+Enter');
  await expect(editor).toHaveCount(0);
  await expect(page.locator('[data-canvas-item][data-selected=true]')).toContainText(text);
}
test('free text saves plain multiline text once, isolates selection, clears existing text, and undoes deletion', async ({ page, design }) => {
  await design.open({ properties: false });
  await create(page, 'Text', 'A <b>plain</b> title\nSecond line');
  const manifest = () => core.readTask(design.project, design.taskId);
  await expect.poll(async () => (await manifest()).canvasItems?.length).toBe(1);
  const item = (await manifest()).canvasItems![0]!;
  expect(item.text).toBe('A <b>plain</b> title\nSecond line'); expect(item.style.fontSize).toBe(24);
  expect((await manifest()).taskRevision).toBe(2);
  const object = page.locator(`[data-canvas-item="${item.id}"]`);
  await expect(object.locator('b')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Canvas item properties' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Artboard properties' })).toHaveCount(0);
  await expect(page.locator('.dc-selected')).toHaveCount(0);
  await object.dblclick(); await page.getByRole('textbox', { name: 'Canvas item text' }).fill('');
  await page.getByRole('textbox', { name: 'Canvas item text' }).press('Control+Enter');
  await expect.poll(async () => (await manifest()).canvasItems![0]!.text).toBe('');
  await expect(object).toBeVisible(); await object.click(); await page.keyboard.press('Delete');
  await expect.poll(async () => (await manifest()).canvasItems?.length).toBe(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(object).toBeVisible(); await page.getByRole('button', { name: 'Redo', exact: true }).click(); await expect(object).toHaveCount(0);
});
test('note uses reference appearance, width and plain text, survives reload, moves and resizes once', async ({ page, design }, testInfo) => {
  await design.open({ properties: false }); await create(page, 'Note', 'User note');
  let item = (await core.readTask(design.project, design.taskId)).canvasItems![0]!;
  expect(item.width).toBe(180); expect(item.style).toEqual({ fontSize: 14, fontWeight: 'normal', color: '#5a4a2a', lineHeight: 1.4, backgroundColor: '#fef4a8', rotation: -2, paddingX: 16, paddingY: 14 });
  const object = page.locator(`[data-canvas-item="${item.id}"]`); await expect(object).toHaveCSS('background-color', 'rgb(254, 244, 168)');
  await page.screenshot({ path: testInfo.outputPath('note-properties-reference.png') });
  const rect = (await object.boundingBox())!;
  await page.mouse.move(rect.x + 30, rect.y + 20); await page.mouse.down(); await page.mouse.move(rect.x + 80, rect.y + 60); await page.mouse.up();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(3);
  let moved = (await core.readTask(design.project, design.taskId)).canvasItems![0]!; expect(moved.x).toBeCloseTo(item.x + 50); expect(moved.y).toBeCloseTo(item.y + 40);
  const handle = (await object.getByRole('button', { name: 'Resize canvas item' }).boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2); await page.mouse.down(); await page.mouse.move(handle.x + handle.width / 2 + 60, handle.y + handle.height / 2); await page.mouse.up();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).canvasItems![0]!.width).toBeCloseTo(240);
  await page.reload(); await expect(object).toContainText('User note');
});
test('new empty drafts and Escape cancel; blur commits and input shortcuts stay text', async ({ page, design }) => {
  await design.open({ properties: false });
  await page.keyboard.press('t'); await page.mouse.click(950, 850);
  const editor = page.getByRole('textbox', { name: 'Canvas item text' }); await expect(editor).toBeFocused();
  await editor.fill('   '); await editor.press('Control+Enter'); await expect(editor).toHaveCount(0);
  expect((await core.readTask(design.project, design.taskId)).canvasItems).toBeUndefined();
  await page.keyboard.press('n'); await page.mouse.click(950, 850); await editor.fill('cancel'); await editor.press('Escape');
  expect((await core.readTask(design.project, design.taskId)).canvasItems).toBeUndefined();
  await page.keyboard.press('t'); await page.mouse.click(950, 850); await editor.pressSequentially('tan');
  await expect(page.getByRole('button', { name: 'Note tool' })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).canvasItems?.[0]?.text).toBe('tan');
});
test('artboard reverse drag creates one correctly placed board and cancel writes nothing', async ({ page, design }) => {
  await design.open({ properties: false });
  const world = await page.locator('.canvas-world').boundingBox();
  await page.getByRole('button', { name: 'Artboard tool', exact: true }).click();
  await page.mouse.move(1000, 900); await page.mouse.down(); await page.mouse.move(900, 800); await page.mouse.up();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).variants[0]!.artboards.length).toBe(3);
  const task = await core.readTask(design.project, design.taskId); expect(task.taskRevision).toBe(2);
  const board = JSON.parse(Buffer.from(await core.getObject(core.openTask(design.project, design.taskId), task.variants[0]!.artboards[2]!.object)).toString()) as core.ArtboardDocumentV1;
  expect(board.width).toBe(100); expect(board.height).toBe(100); expect(board.projectData.dcCanvas).toEqual({ x: 900 - world!.x, y: 800 - world!.y });
  await page.getByRole('button', { name: 'Artboard tool' }).click(); await page.mouse.move(600, 700); await page.mouse.down(); await page.mouse.move(650, 750); await page.keyboard.press('Escape'); await page.mouse.up();
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});
for (const zoom of [10, 100, 400]) test(`placement over artboards uses world coordinates at ${zoom}% and pan`, async ({ page, design }) => {
  await design.open({ properties: false }); const control = await zoomControl(page); await control.fill(String(zoom)); await control.press('Enter'); await page.keyboard.press('Escape');
  await page.locator('.canvas-viewport').dispatchEvent('wheel', { deltaX: 31.5, deltaY: 22.5 });
  const world = await page.locator('.canvas-world').boundingBox();
  await create(page, 'Text', 'Placed', 500, 500);
  const item = (await core.readTask(design.project, design.taskId)).canvasItems![0]!;
  expect(item.x).toBeCloseTo((500 - world!.x) / (zoom / 100), 2); expect(item.y).toBeCloseTo((500 - world!.y) / (zoom / 100), 2);
});

test('first artboard and direction are atomic and can be undone and redone', async ({ page, design }) => {
  await design.open({ properties: false }); const original = await core.readTask(design.project, design.taskId);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: original.taskRevision, operations: [{ type: 'variant.delete', variantId: original.variants[0]!.id }] });
  await expect(page.locator('[data-dc-artboard]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Artboard tool' }).click(); await page.mouse.click(650, 500);
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).variants.length).toBe(1);
  const created = await core.readTask(design.project, design.taskId); expect(created.taskRevision).toBe(3); expect(created.variants[0]!.artboards).toHaveLength(1);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).variants.length).toBe(0);
  await page.getByRole('button', { name: 'Redo', exact: true }).click(); await expect(page.locator('[data-dc-artboard]')).toHaveCount(1);
});
test('Space temporarily pans and restores the creation tool; IME and modal keys do not switch tools', async ({ page, design }) => {
  await design.open({ properties: false }); await page.mouse.click(700, 900); await page.keyboard.press('n'); await expect(page.getByRole('button', { name: 'Note tool' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.down('Space'); await expect(page.getByRole('button', { name: 'Hand', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.move(700, 800); await page.mouse.down(); await page.mouse.move(750, 800); await page.mouse.up(); await page.keyboard.up('Space');
  await expect(page.getByRole('button', { name: 'Note tool' })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('body').dispatchEvent('keydown', { key: 't', isComposing: true }); await expect(page.getByRole('button', { name: 'Note tool' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Task menu', exact: true }).click(); await page.keyboard.press('t'); await expect(page.getByRole('button', { name: 'Note tool' })).toHaveAttribute('aria-pressed', 'true');
});

test('new artboard opens its own properties, keeps current dimensions and cancels flat drags', async ({ page, design }) => {
  await design.open({ properties: false }); await page.keyboard.press('a'); await page.mouse.click(950, 850);
  await expect(page.getByRole('region', { name: 'Artboard properties' })).toBeVisible();
  await expect(page.getByRole('spinbutton', { name: 'Artboard width', exact: true })).toHaveValue(String(design.artboard.width));
  await expect(page.getByRole('spinbutton', { name: 'Artboard height', exact: true })).toHaveValue(String(design.artboard.height));
  await page.getByRole('button', { name: 'Artboard tool' }).click(); await page.mouse.move(700, 800); await page.mouse.down(); await page.mouse.move(800, 800); await page.mouse.up();
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});
for (const cancel of ['pointercancel', 'blur']) test(`${cancel} cancels item and artboard gestures without writes or a stuck pending lock`, async ({ page, design }) => {
  await design.open({ properties: false }); await create(page, 'Text', 'Cancel movement');
  const object = page.locator('[data-canvas-item]'); const box = (await object.boundingBox())!;
  await page.mouse.move(box.x + 15, box.y + 15); await page.mouse.down(); await page.mouse.move(box.x + 55, box.y + 35);
  if (cancel === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur'))); else await object.dispatchEvent('pointercancel');
  await page.mouse.up(); expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
  await page.getByRole('button', { name: 'Artboard tool' }).click(); await page.mouse.move(600, 700); await page.mouse.down(); await page.mouse.move(650, 750);
  if (cancel === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur'))); else await page.getByLabel('Canvas placement surface').dispatchEvent('pointercancel');
  await page.mouse.up(); await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});
test('SSE refresh keeps a local text draft and stale submission reports conflict without replacing remote text', async ({ page, design }) => {
  await design.open({ properties: false }); await create(page, 'Text', 'Initial'); const item = (await core.readTask(design.project, design.taskId)).canvasItems![0]!;
  await page.getByRole('button', { name: 'Save status details' }).click();
  const revision = page.locator('.studio-status').getByText(/layers · revision/);
  await expect(revision).toContainText('revision 2');
  await page.locator('[data-canvas-item]').dblclick(); const editor = page.getByRole('textbox', { name: 'Canvas item text' }); await editor.fill('Unsaved local');
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 2, operations: [{ type: 'canvas.item.patch', itemId: item.id, path: ['text'], value: 'Remote wins' }] });
  await expect(revision).toContainText('revision 3');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await expect(editor).toHaveValue('Unsaved local'); await editor.press('Control+Enter');
  await expect(page.getByRole('alert')).toContainText(/canonical design changed|conflict/i); await expect(page.locator('[data-canvas-item]')).toHaveText('Remote wins');
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(3);
});
test('same-property gesture conflict rereads canonical item and safe concurrent text has no destructive Undo', async ({ page, design }) => {
  await design.open({ properties: false }); await create(page, 'Note', 'Initial'); const item = (await core.readTask(design.project, design.taskId)).canvasItems![0]!;
  const object = page.locator('[data-canvas-item]'); let box = (await object.boundingBox())!;
  await page.mouse.move(box.x + 30, box.y + 20); await page.mouse.down(); await page.mouse.move(box.x + 65, box.y + 40);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 2, operations: [{ type: 'canvas.item.patch', itemId: item.id, path: ['x'], value: item.x + 10 }] });
  await page.mouse.up(); await expect(page.getByRole('status')).toHaveText('conflict'); expect((await core.readTask(design.project, design.taskId)).canvasItems![0]!.x).toBe(item.x + 10);
  box = (await object.boundingBox())!; await page.mouse.move(box.x + 30, box.y + 20); await page.mouse.down(); await page.mouse.move(box.x + 65, box.y + 40);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 3, operations: [{ type: 'canvas.item.patch', itemId: item.id, path: ['text'], value: 'Agent text' }] });
  await page.mouse.up(); await expect(object).toContainText('Agent text'); await expect(page.getByRole('status')).toHaveText('saved');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled(); expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(5);
});
test('brief guard and 30-board quota never create canonical content', async ({ page, design }) => {
  await design.open({ properties: false });
  const manifest = await core.readTask(design.project, design.taskId);
  const brief = JSON.parse(Buffer.from(await core.getObject(core.openTask(design.project, design.taskId), manifest.briefObject!)).toString()) as core.BriefV1;
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'brief.set', brief: { ...brief, confirmed: false } }] });
  await expect(page.getByRole('button', { name: 'Artboard tool' })).toHaveAttribute('title', /Confirm the design brief/);
  await page.keyboard.press('a'); await expect(page.getByRole('button', { name: 'Artboard tool' })).toHaveAttribute('aria-pressed', 'false');
  await page.getByRole('button', { name: 'Artboard tool' }).click(); await expect(page.getByRole('alert')).toContainText('Confirm the design brief'); expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
  const boards = Array.from({ length: 28 }, (_, index) => ({ ...design.artboard, id: crypto.randomUUID(), name: `Quota fixture ${index}` }));
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 2, operations: [{ type: 'brief.set', brief }, ...boards.map(artboard => ({ type: 'artboard.create' as const, variantId: manifest.variants[0]!.id, artboard }))] });
  await expect(page.getByRole('button', { name: 'Artboard tool' })).toHaveAttribute('title', /30 artboards maximum/);
  await page.getByRole('button', { name: 'Artboard tool' }).click(); await expect(page.getByRole('alert')).toContainText('30 artboards maximum'); expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(3);
});
test('properties commit once and snapshot restoration invalidates item undo history', async ({ page, design }) => {
  await design.open({ properties: false }); await create(page, 'Text', 'Snapshot original');
  const font = page.getByRole('spinbutton', { name: 'Canvas item font size' }); await font.fill('36'); await font.press('Enter');
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).canvasItems![0]!.style.fontSize).toBe(36);
  await page.getByRole('button', { name: 'Task menu', exact: true }).click(); await page.getByRole('button', { name: 'Versions', exact: true }).click();
  await page.getByLabel('Snapshot name').fill('Item checkpoint'); await page.getByRole('button', { name: 'Save snapshot', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Restore Item checkpoint', exact: true })).toBeVisible(); await page.keyboard.press('Escape');
  await page.locator('[data-canvas-item]').dblclick(); await page.getByRole('textbox', { name: 'Canvas item text' }).fill('After snapshot'); await page.getByRole('textbox', { name: 'Canvas item text' }).press('Control+Enter'); await expect(page.locator('[data-canvas-item]')).toContainText('After snapshot');
  await page.getByRole('button', { name: 'Task menu', exact: true }).click(); await page.getByRole('button', { name: 'Versions', exact: true }).click(); await page.getByRole('button', { name: 'Restore Item checkpoint', exact: true }).click();
  await expect(page.locator('[data-canvas-item]')).toContainText('Snapshot original'); await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});

test('remote deletion closes its local editor without a stuck dirty guard or recreating the item', async ({ page, design }) => {
  await design.open({ properties: false }); await create(page, 'Text', 'Delete remotely'); const item = (await core.readTask(design.project, design.taskId)).canvasItems![0]!;
  await page.locator('[data-canvas-item]').dblclick(); await page.getByRole('textbox', { name: 'Canvas item text' }).fill('Local');
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 2, operations: [{ type: 'canvas.item.delete', itemId: item.id }] });
  await expect(page.getByRole('textbox', { name: 'Canvas item text' })).toHaveCount(0); await expect(page.getByRole('button', { name: 'Text tool' })).toBeEnabled();
  await expect(page.getByRole('alert')).toContainText(/removed|deleted/i); expect((await core.readTask(design.project, design.taskId)).canvasItems).toEqual([]);
});
test('selected artboard and canvas item chrome remain usable at narrow widths', async ({ page, design }) => {
  await page.setViewportSize({ width: 650, height: 850 }); await design.open({ properties: false, view: 'initial' });
  await page.getByRole('button', { name: 'Text tool' }).click(); await page.mouse.click(100, 650); const editor = page.getByRole('textbox', { name: 'Canvas item text' }); await editor.fill('Small canvas'); await editor.press('Control+Enter'); await expect(page.getByRole('region', { name: 'Canvas item properties' })).toBeVisible();
  for (const name of ['Undo', 'Redo', 'Text tool', 'Artboard tool', 'Note tool', 'Comments', 'Preview prototype']) {
    const control = page.getByRole('button', { name, exact: true }); await expect(control).toBeVisible();
    expect(await control.evaluate(element => { const rect = element.getBoundingClientRect(); return element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)); })).toBe(true);
  }
});

test('zero-board canvas creates both item kinds, edits empty text and fits their rendered bounds', async ({ page, design }, testInfo) => {
  await design.open({ properties: false }); const original = await core.readTask(design.project, design.taskId);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'variant.delete', variantId: original.variants[0]!.id }] });
  await expect(page.locator('[data-dc-artboard]')).toHaveCount(0);
  await create(page, 'Text', 'No-board text', 500, 500); await create(page, 'Note', 'No-board note', 900, 600);
  const text = page.locator('[data-item-type=text]'); await text.dblclick(); await page.getByRole('textbox', { name: 'Canvas item text' }).fill(''); await page.getByRole('textbox', { name: 'Canvas item text' }).press('Control+Enter');
  await expect(text).toBeVisible(); await text.click(); await expect(page.getByRole('region', { name: 'Canvas item properties' })).toBeVisible();
  const task = await core.readTask(design.project, design.taskId); const note = task.canvasItems!.find(item => item.type === 'note')!;
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: task.taskRevision, operations: [{ type: 'canvas.item.patch', itemId: note.id, path: ['x'], value: 4000 }] });
  await expect(page.locator('[data-item-type=note]')).toHaveCSS('left', '4000px');
  await page.getByRole('button', { name: /^Zoom:/ }).click(); await page.getByRole('button', { name: 'Fit all', exact: true }).click(); await page.keyboard.press('Escape');
  const viewport = (await page.locator('.canvas-viewport').boundingBox())!;
  for (const object of await page.locator('[data-canvas-item]').all()) { const rect = (await object.boundingBox())!; expect(rect.x).toBeGreaterThanOrEqual(viewport.x); expect(rect.x + rect.width).toBeLessThanOrEqual(viewport.x + viewport.width); expect(rect.y).toBeGreaterThan(75); }
  expect((await core.readTask(design.project, design.taskId)).variants).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('zero-board-text-note-fit.png') });
  await page.reload(); await expect(page.locator('[data-canvas-item]')).toHaveCount(2); await expect(text).toBeVisible();
});
test('canvas objects stay out of board projections and Play, and canonical stacking survives delete Undo', async ({ page, design }, testInfo) => {
  await design.open({ properties: false }); await create(page, 'Text', 'Canvas-only unique title', 400, 400); await create(page, 'Note', 'Canvas-only unique note', 400, 400);
  const original = (await core.readTask(design.project, design.taskId)).canvasItems!;
  const note = page.locator('[data-item-type=note]'); await note.click(); await page.keyboard.press('Delete'); await expect(note).toHaveCount(0); await page.getByRole('button', { name: 'Undo', exact: true }).click(); await expect(note).toBeVisible();
  expect((await core.readTask(design.project, design.taskId)).canvasItems!.map(item => item.id)).toEqual(original.map(item => item.id));
  expect(await page.locator('[data-canvas-item]').evaluateAll(elements => elements.map(element => element.getAttribute('data-canvas-item')))).toEqual(original.map(item => item.id));
  // Read the actual owned iframe projection through its published URL instead of inventing an endpoint.
  const published = await page.getByTitle('Preview: Second').getAttribute('src'); const content = await (await page.request.get(new URL(published!, page.url()).href)).text();
  expect(content).not.toContain('Canvas-only unique');
  await page.screenshot({ path: testInfo.outputPath('text-note-canvas.png') });
  await page.getByRole('button', { name: 'Preview prototype', exact: true }).click();
  const preview = page.locator('.prototype-preview'); await expect(preview).toBeVisible(); await expect(preview.locator('[data-canvas-item]')).toHaveCount(0);
  await expect(preview.frameLocator('iframe').locator('body')).not.toContainText('Canvas-only unique');
});

test('tool shortcuts work from the owned active editor and ignore its text edit', async ({ page, design }) => {
  await design.open({ properties: false });
  const node = page.frameLocator('.gjs-frame').locator('[data-dc-id]').first(); await node.dblclick();
  await page.keyboard.press('t'); await expect(page.getByRole('button', { name: 'Text tool' })).toHaveAttribute('aria-pressed', 'false');
  await page.keyboard.press('Escape'); await page.keyboard.press('n');
  await expect(page.getByRole('button', { name: 'Note tool' })).toHaveAttribute('aria-pressed', 'true');
});

test('Fit targets the selected canvas item instead of the last active artboard', async ({ page, design }) => {
  await design.open({ properties: false }); await create(page, 'Note', 'Fit this note', 950, 850);
  await page.getByRole('button', { name: /^Zoom:/ }).click(); await page.getByRole('button', { name: 'Fit', exact: true }).click(); await page.keyboard.press('Escape');
  const viewport = (await page.locator('.canvas-viewport').boundingBox())!; const note = (await page.locator('[data-canvas-item]').boundingBox())!;
  expect(note.x).toBeGreaterThan(viewport.x + 20); expect(note.x + note.width).toBeLessThan(viewport.x + viewport.width - 20);
  expect(note.y).toBeGreaterThan(60); expect(note.y + note.height).toBeLessThan(viewport.y + viewport.height - 20);
  expect(note.width).toBeGreaterThan(viewport.width / 2);
});

test('empty-canvas Note then Text then first Artboard retain three-step Undo and Redo continuity', async ({ page, design }) => {
  await design.open({ properties: false }); const original = await core.readTask(design.project, design.taskId);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'variant.delete', variantId: original.variants[0]!.id }] });
  await expect(page.locator('[data-dc-artboard]')).toHaveCount(0);
  await create(page, 'Note', 'First note', 500, 500); await create(page, 'Text', 'Second text', 900, 600);
  const items = (await core.readTask(design.project, design.taskId)).canvasItems!;
  await page.getByRole('button', { name: 'Artboard tool' }).click(); await page.mouse.click(650, 750); await expect(page.locator('[data-dc-artboard]')).toHaveCount(1);
  const undo = page.getByRole('button', { name: 'Undo', exact: true }); const redo = page.getByRole('button', { name: 'Redo', exact: true });
  await undo.click(); await expect(page.locator('[data-dc-artboard]')).toHaveCount(0);
  await expect(undo).toBeEnabled(); await undo.click(); await expect(page.locator('[data-canvas-item]')).toHaveCount(1);
  await undo.click(); await expect(page.locator('[data-canvas-item]')).toHaveCount(0);
  await redo.click(); await expect(page.locator('[data-canvas-item]')).toHaveCount(1);
  await redo.click(); await expect(page.locator('[data-canvas-item]')).toHaveCount(2);
  await redo.click(); await expect(page.locator('[data-dc-artboard]')).toHaveCount(1);
  expect((await core.readTask(design.project, design.taskId)).canvasItems).toEqual(items);
});

test('placement over a passive board stays a free canvas object and keeps board projections unchanged', async ({ page, design }) => {
  await design.open({ properties: false }); const original = await core.readTask(design.project, design.taskId);
  const passive = page.getByTitle('Preview: Second'); const bounds = (await passive.boundingBox())!;
  await create(page, 'Text', 'Above passive board', bounds.x + 70, bounds.y + 70);
  const after = await core.readTask(design.project, design.taskId); expect(after.variants[0]!.artboards).toEqual(original.variants[0]!.artboards); expect(after.canvasItems).toHaveLength(1);
  await expect(page.getByLabel(`Editor: ${design.artboard.name}`, { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Canvas item properties' })).toBeVisible();
});

test('canvas font size and width preview locally, Escape restores, and Enter commits one captured-base change', async ({ page, design }) => {
  await design.open({ properties: false }); await create(page, 'Text', 'Preview properties'); const item = page.locator('[data-canvas-item]');
  const font = page.getByRole('spinbutton', { name: 'Canvas item font size' }); await font.fill('48');
  await expect(item).toHaveCSS('font-size', '48px'); expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
  await font.press('Escape'); await expect(item).toHaveCSS('font-size', '24px'); await expect(font).toHaveValue('24'); expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
  const width = page.getByRole('spinbutton', { name: 'Canvas item width' }); await width.fill('240'); await expect(item).toHaveCSS('width', '240px'); expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
  await width.press('Enter'); await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(3); expect((await core.readTask(design.project, design.taskId)).canvasItems![0]!.width).toBe(240);
  await page.getByRole('button', { name: 'Undo', exact: true }).click(); await expect(item).toHaveCSS('width', '320px');
});
test('incoming SSE explicitly discards a dirty canvas-property preview without rebasing or overwriting', async ({ page, design }) => {
  await design.open({ properties: false }); await create(page, 'Note', 'Remote properties'); const item = (await core.readTask(design.project, design.taskId)).canvasItems![0]!;
  const font = page.getByRole('spinbutton', { name: 'Canvas item font size' }); await font.fill('32'); await expect(page.locator('[data-canvas-item]')).toHaveCSS('font-size', '32px');
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 2, operations: [{ type: 'canvas.item.patch', itemId: item.id, path: ['style', 'fontSize'], value: 20 }] });
  await expect(page.getByRole('alert')).toContainText(/property draft discarded.*canonical design changed/i); await expect(font).toHaveValue('20'); await expect(page.locator('[data-canvas-item]')).toHaveCSS('font-size', '20px');
  await font.press('Enter'); expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(3); await expect(page.getByRole('button', { name: 'Text tool' })).toBeEnabled();
});

test('window blur restores the pre-Space tool without keyup and stale keyup preserves a later explicit choice', async ({ page, design }) => {
  await design.open({ properties: false }); await page.mouse.click(700, 900); await page.keyboard.press('n');
  await page.keyboard.down('Space'); await expect(page.getByRole('button', { name: 'Hand', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.evaluate(() => { window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); });
  // No keyup has reached Studio: focus loss must restore and retire the temporary tool itself.
  await expect(page.getByRole('button', { name: 'Note tool' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Text tool', exact: true }).click();
  await page.keyboard.up('Space'); await expect(page.getByRole('button', { name: 'Text tool' })).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.click(950, 850); await expect(page.getByRole('textbox', { name: 'Canvas item text' })).toBeFocused();
  await page.getByRole('textbox', { name: 'Canvas item text' }).fill('Restored after blur'); await page.getByRole('textbox', { name: 'Canvas item text' }).press('Control+Enter');
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).canvasItems?.[0]?.type).toBe('text');
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});
