import { test, expect, core, ids } from './fixture.js';
import { board } from '../test/editing-fixture.js';

const revision = async (design: { project: core.ProjectContext; taskId: string }) => (await core.readTask(design.project, design.taskId)).taskRevision;

test('static active and passive headers have only Focus then Export with fixed screen dimensions', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' });
  for (const name of ['Page', 'Second']) {
    const header = page.locator('.canvas-artboard').filter({ has: page.getByRole('textbox', { name: `Artboard title ${name}`, exact: true }) }).locator('.dc-btns');
    expect(await header.getByRole('button').evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))).toEqual([`Focus ${name}`, `Export ${name}`]);
  }
  await page.locator('.canvas-artboard').first().click({ position: { x: 10, y: 10 } });
  const actions = page.locator('.canvas-artboard').first().locator('.dc-btns > button');
  expect(await actions.evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))).toEqual(['Focus Page', 'Export Page']);
  const before = await actions.evaluateAll(buttons => buttons.map(button => { const rect = button.getBoundingClientRect(); return [rect.width, rect.height]; }));
  await page.getByRole('button', { name: /^Zoom: \d+%$/ }).click(); await page.getByRole('spinbutton', { name: 'Canvas zoom percent' }).fill('75'); await page.getByRole('spinbutton', { name: 'Canvas zoom percent' }).press('Enter'); await page.keyboard.press('Escape');
  for (const dimensions of before) { expect(dimensions[0]).toBeCloseTo(22, 2); expect(dimensions[1]).toBeCloseTo(22, 2); }
  const after = await actions.evaluateAll(buttons => buttons.map(button => { const rect = button.getBoundingClientRect(); return [rect.width, rect.height]; }));
  for (let index = 0; index < before.length; index++) { expect(after[index]![0]).toBeCloseTo(before[index]![0]!, 2); expect(after[index]![1]).toBeCloseTo(before[index]![1]!, 2); }
  expect(await revision(design)).toBe(1);
});

test('passive Focus uses the clicked board without writes or replacing the sole editor', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' });
  await page.locator('.gjs-frame').evaluate(frame => frame.setAttribute('data-identity', 'retained'));
  const focus = page.getByRole('button', { name: 'Focus Second', exact: true }); await focus.focus(); await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Artboard focus preview' });
  await expect(dialog.locator('iframe')).toHaveAttribute('title', 'Focus preview: Second'); await expect(page.locator('.gjs-editor')).toHaveCount(1); await expect(page.locator('.gjs-frame[data-identity=retained]')).toHaveCount(1);
  await page.keyboard.press('Escape'); await expect(focus).toBeFocused(); expect(await revision(design)).toBe(1);
});

test('direct passive Export binds current scope to the clicked board without canonical writes', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' });
  const second = (await core.readTask(design.project, design.taskId)).variants[0]!.artboards[1]!.id;
  const requests: { command: string; artboardIds: string[] }[] = [];
  await page.route('**/commands', async route => {
    const body = route.request().postDataJSON();
    if (body.command === 'export png') { requests.push(body.input); await route.fulfill({ json: { ok: true, data: { results: [] } } }); } else await route.continue();
  });
  const action = page.getByRole('button', { name: 'Export Second', exact: true }); await expect(action).toBeVisible(); await action.focus(); await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Export design' }); await expect(dialog).toBeVisible();
  await expect(page.locator('.canvas-artboard:has(.gjs-editor)')).toHaveAttribute('data-dc-artboard', second); await expect(page.locator('.gjs-editor')).toHaveCount(1);
  await expect(dialog.getByLabel('Export scope', { exact: true })).toHaveValue('current'); await dialog.getByLabel('Export destination', { exact: true }).fill('/tmp/header-parity-export'); await dialog.getByRole('button', { name: 'Export artboards', exact: true }).click();
  await expect.poll(() => requests.length).toBe(1); expect(requests[0]!.artboardIds).toEqual([second]);
  await dialog.getByLabel('Export scope', { exact: true }).selectOption('all'); await page.keyboard.press('Escape'); await expect(action).toBeFocused();
  const activeAction = page.getByRole('button', { name: 'Export Second', exact: true }); await activeAction.focus(); await page.keyboard.press('Enter');
  await expect(dialog.getByLabel('Export scope', { exact: true })).toHaveValue('current');
  await dialog.getByRole('button', { name: 'Export artboards', exact: true }).click(); await expect.poll(() => requests.length).toBe(2); expect(requests[1]!.artboardIds).toEqual([second]);
  await page.keyboard.press('Escape'); await expect(activeAction).toBeFocused(); expect(await revision(design)).toBe(1);
});

test('only linked prototype boards replace Focus with Play and preserve navigation and both play modes', async ({ page, design }) => {
  const task = await core.readTask(design.project, design.taskId); const second = task.variants[0]!.artboards[1]!.id;
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: { ...design.artboard, interactions: [{ triggerNodeId: ids[0]!, event: 'click', action: { type: 'navigate', targetArtboardId: second } }] } }] });
  await design.open();
  const actions = page.locator('.canvas-artboard').first().locator('.dc-btns > button'); expect(await actions.evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))).toEqual(['Export Page', 'Play Page']);
  const play = page.getByRole('button', { name: 'Play Page', exact: true }); await play.focus(); await page.keyboard.press('Enter'); await page.keyboard.press('Escape'); await expect(play).toBeFocused();
  await play.click(); await page.getByRole('button', { name: 'Play on canvas', exact: true }).click();
  await page.frameLocator('iframe[title="Prototype: Page"]').locator(`[data-dc-id="${ids[0]}"]`).click(); await expect(page.locator('iframe[title="Prototype: Second"]')).toBeVisible();
  await page.getByRole('button', { name: 'Close preview', exact: true }).click(); await expect(play).toBeFocused();
  await play.click(); await page.getByRole('button', { name: 'Play full screen', exact: true }).click(); await expect(page.getByRole('dialog', { name: 'Prototype preview' })).toBeVisible();
  expect(await revision(design)).toBe(2);
});


test('pending canonical edits disable direct Focus and Export on active and passive boards', async ({ page, design }) => {
  await design.open(); let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/commands', async route => { if (route.request().postDataJSON().command === 'transaction apply') await held; await route.continue(); });
  await page.getByLabel('Artboard width', { exact: true }).fill('900'); await page.getByLabel('Artboard width', { exact: true }).press('Tab');
  for (const name of ['Page', 'Second']) for (const action of ['Focus', 'Export']) await expect(page.getByRole('button', { name: `${action} ${name}`, exact: true })).toBeDisabled();
  await expect(page.getByRole('dialog', { name: 'Export design' })).toHaveCount(0); release();
  for (const name of ['Page', 'Second']) for (const action of ['Focus', 'Export']) await expect(page.getByRole('button', { name: `${action} ${name}`, exact: true })).toBeEnabled();
  expect(await revision(design)).toBe(2);
});


test('a superseded passive Export cancels after another board becomes the sole editor', async ({ page, design }) => {
  const task = await core.readTask(design.project, design.taskId); const second = task.variants[0]!.artboards[1]!.id; const third = { ...board(), name: 'Third' };
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.create', variantId: task.variants[0]!.id, artboard: third }] });
  await design.open({ properties: false, view: 'initial' });
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }); let requested!: () => void; const started = new Promise<void>(resolve => { requested = resolve; }); const exports: string[] = [];
  await page.route('**/commands', async route => {
    const body = route.request().postDataJSON();
    if (body.command.startsWith('export ')) exports.push(body.command);
    if (body.command === 'context' && body.input.artboardId === second) { requested(); await held; }
    await route.continue();
  });
  try {
    await page.getByRole('button', { name: 'Export Second', exact: true }).click(); await started;
    await page.getByRole('button', { name: 'Edit Third', exact: true }).click();
    await expect(page.locator('.canvas-artboard:has(.gjs-editor)')).toHaveAttribute('data-dc-artboard', third.id);
    const staleResponse = page.waitForResponse(response => { if (!response.url().endsWith('/commands')) return false; const body = response.request().postDataJSON(); return body.command === 'context' && body.input.artboardId === second; });
    release(); await (await staleResponse).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.getByRole('dialog', { name: 'Export design' })).toHaveCount(0);
    await expect(page.locator('.canvas-artboard:has(.gjs-editor)')).toHaveAttribute('data-dc-artboard', third.id); await expect(page.locator('.gjs-editor')).toHaveCount(1);
    expect(exports).toEqual([]); expect(await revision(design)).toBe(2);
  } finally { release(); }
});

test('a failed passive Export activation does not open an untargeted export dialog', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' }); const second = (await core.readTask(design.project, design.taskId)).variants[0]!.artboards[1]!.id;
  await page.route('**/commands', async route => {
    const body = route.request().postDataJSON();
    if (body.command === 'context' && body.input.artboardId === second) await route.fulfill({ status: 503, json: { ok: false, error: { message: 'Synthetic activation unavailable' } } }); else await route.continue();
  });
  await page.getByRole('button', { name: 'Export Second', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Synthetic activation unavailable');
  await expect(page.getByRole('dialog', { name: 'Export design' })).toHaveCount(0); expect(await revision(design)).toBe(1);
});
