import { test, expect, core, ids, taskAction } from './fixture.js';
import { layers, rootComponent } from '../src/editor/commands.js';
import type { Page } from '@playwright/test';
type Design = { project: core.ProjectContext; taskId: string; artboard: core.ArtboardDocumentV1 };
async function readBoard(design: Design) {
  const manifest = await core.readTask(design.project, design.taskId);
  const ref = manifest.variants.flatMap(variant => variant.artboards).find(board => board.id === design.artboard.id)!;
  return JSON.parse(Buffer.from(await core.getObject(core.openTask(design.project, design.taskId), ref.object)).toString()) as core.ArtboardDocumentV1;
}
async function replace(design: Design, artboard: core.ArtboardDocumentV1) {
  const manifest = await core.readTask(design.project, design.taskId);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: manifest.taskRevision, operations: [{ type: 'artboard.replace', artboard }] });
}
const target = (page: Page, id = ids[0]!) => page.frameLocator('.gjs-frame').locator(`[data-dc-id="${id}"]`);
const revision = async (design: Design) => (await core.readTask(design.project, design.taskId)).taskRevision;
const content = async (design: Design) => JSON.stringify(layers(await readBoard(design))[0]!.component);
async function edit(page: Page, text: string) { const node = target(page); await node.dblclick(); await expect(node).toHaveAttribute('contenteditable', 'plaintext-only'); await node.fill(text); return node; }

test('toolbar Undo and Redo stay visible and reverse one explicitly submitted text transaction at a time', async ({ page, design }) => {
  await design.open();
  const capsule = page.locator('.studio-title-capsule');
  const undo = capsule.getByRole('button', { name: 'Undo', exact: true });
  const redo = capsule.getByRole('button', { name: 'Redo', exact: true });
  await expect(undo).toBeVisible(); await expect(redo).toBeVisible();
  await expect(undo).toBeDisabled(); await expect(redo).toBeDisabled();
  await capsule.getByRole('button', { name: 'Task menu', exact: true }).click();
  for (const name of ['Undo', 'Redo']) {
    await expect(page.getByRole('button', { name, exact: true })).toHaveCount(1);
    await expect(page.getByRole('dialog', { name: 'Task actions' }).getByRole('button', { name, exact: true })).toHaveCount(0);
  }
  await page.keyboard.press('Escape');
  const node = await edit(page, 'A local draft');
  await expect(node).toHaveText('A local draft'); expect(await content(design)).toContain('Layer 1'); expect(await revision(design)).toBe(1);
  await expect(page.getByRole('status')).toHaveText('saved'); await expect(page.locator('.gjs-editor')).toHaveCount(1);
  await node.press('Enter'); await expect.poll(() => content(design)).toContain('A local draft'); expect(await revision(design)).toBe(2);
  await expect(target(page)).not.toHaveAttribute('contenteditable');
  await expect(undo).toBeEnabled(); await expect(redo).toBeDisabled();
  await undo.click(); await expect(target(page)).toHaveText('Layer 1'); expect(await content(design)).toContain('Layer 1'); expect(await revision(design)).toBe(3);
  await expect(undo).toBeDisabled(); await expect(redo).toBeEnabled();
  await redo.click(); await expect(target(page)).toHaveText('A local draft'); expect(await content(design)).toContain('A local draft'); expect(await revision(design)).toBe(4);
  await expect(undo).toBeEnabled(); await expect(redo).toBeDisabled();
});

test('toolbar history stays disabled through an in-flight save and its rejected-save recovery', async ({ page, design }) => {
  await design.open();
  const capsule = page.locator('.studio-title-capsule');
  const undo = capsule.getByRole('button', { name: 'Undo', exact: true }); const redo = capsule.getByRole('button', { name: 'Redo', exact: true });
  for (const text of ['First change', 'Second change']) {
    await edit(page, text); await target(page).press('Enter'); await expect(undo).toBeEnabled(); await expect.poll(() => content(design)).toContain(text);
  }
  await undo.click(); await expect(redo).toBeEnabled(); await expect(undo).toBeEnabled();
  expect(await revision(design)).toBe(4); expect(await content(design)).toContain('First change');
  let releaseSave!: () => void; const save = new Promise<void>(resolve => { releaseSave = resolve; });
  let releaseRecovery!: () => void; const recovery = new Promise<void>(resolve => { releaseRecovery = resolve; });
  let submitted = 0; let recovering = false;
  await page.route('**/commands', async route => {
    if (route.request().postDataJSON().command !== 'transaction apply') { await route.continue(); return; }
    submitted++; await save;
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'TEST_REJECTED', message: 'Intentional history recovery rejection' } }) });
  });
  await page.route('**/manifest', async route => { recovering = true; await recovery; await route.continue(); });
  try {
    await edit(page, 'Rejected change'); await target(page).press('Enter');
    await expect.poll(() => submitted).toBe(1); await expect(undo).toBeDisabled(); await expect(redo).toBeDisabled();
    expect(await revision(design)).toBe(4);
    releaseSave(); await expect.poll(() => recovering).toBe(true);
    await expect(undo).toBeDisabled(); await expect(redo).toBeDisabled();
  } finally { releaseSave(); releaseRecovery(); }
  await expect(undo).toBeEnabled(); await expect(redo).toBeEnabled(); await expect(target(page)).toHaveText('First change');
  expect(submitted).toBe(1); expect(await revision(design)).toBe(4); expect(await content(design)).toContain('First change');
  await page.unroute('**/commands'); await page.unroute('**/manifest');
  await redo.click(); await expect(target(page)).toHaveText('Second change'); expect(await revision(design)).toBe(5);
});

test('Properties text previews locally with dirty hint and explicit shortcut submission deduplicates blur', async ({ page, design }) => {
  await design.open(); await target(page).click(); const field = page.getByLabel('Text content', { exact: true });
  await field.fill('<b>plain draft</b>'); await expect(target(page)).toHaveText('<b>plain draft</b>');
  await expect(target(page).locator('b')).toHaveCount(0); await expect(page.getByText('Unsaved text')).toBeVisible();
  expect(await revision(design)).toBe(1); await field.press('Control+Enter'); await field.blur();
  await expect.poll(() => content(design)).toContain('<b>plain draft</b>'); expect(await revision(design)).toBe(2);
  await expect(page.getByText('Unsaved text')).toHaveCount(0);
  await (await taskAction(page, 'Undo')).click(); await expect(target(page)).toHaveText('Layer 1'); expect(await revision(design)).toBe(3);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});

for (const source of ['canvas', 'properties'] as const) test(`${source} newlines survive commit, reload and passive projection with authored styles intact`, async ({ page, design }) => {
  await design.open();
  if (source === 'canvas') {
    const node = await edit(page, 'First'); await node.press('End'); await node.press('Shift+Enter'); await page.keyboard.insertText('Second');
    expect(await revision(design)).toBe(1); await node.press('Enter'); await page.keyboard.insertText('Third'); expect(await revision(design)).toBe(1);
    expect(await node.innerText()).toBe('First\nSecond\nThird'); await node.press('Meta+Enter');
  } else {
    await target(page).click(); const field = page.getByLabel('Text content', { exact: true }); await field.fill('First'); await field.press('End'); await field.press('Enter'); await page.keyboard.insertText('Second'); await field.press('Enter'); await page.keyboard.insertText('Third');
    expect(await revision(design)).toBe(1); await field.press('Tab');
  }
  await expect.poll(() => revision(design)).toBe(2);
  const checkLines = (node: ReturnType<typeof target>) => expect(async () => {
    expect(await node.evaluate(element => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT); const tops: number[] = [];
      while (walker.nextNode()) { const text = walker.currentNode; for (let i = 0; i < (text.textContent?.length ?? 0); i++) { if (!/\S/.test(text.textContent![i]!)) continue; const range = document.createRange(); range.setStart(text, i); range.setEnd(text, i + 1); tops.push(range.getBoundingClientRect().top); } }
      return new Set(tops).size;
    })).toBe(3);
  }).toPass({ timeout: 10_000 });
  await checkLines(target(page)); await page.reload(); await expect(page.locator('.gjs-editor')).toHaveCount(1); await checkLines(target(page));
  const canonical = await readBoard(design); expect(layers(canonical)[0]!.component.style).toEqual({ left: '0px', top: '0px', width: '100px', height: '40px', 'white-space': 'pre-wrap' });
  expect(JSON.stringify(canonical)).not.toMatch(/contenteditable|dc-editable|spellcheck|box-shadow/);
  await page.getByRole('button', { name: 'Edit Second', exact: true }).click();
  const passive = page.locator(`[data-dc-artboard="${design.artboard.id}"] iframe`).contentFrame().locator(`[data-dc-id="${ids[0]}"]`);
  await expect(passive).toBeVisible(); await checkLines(passive); await expect(passive).not.toHaveAttribute('contenteditable');
});

test('canvas Escape/noop make no write, IME Enter does not submit, paste remains plain text', async ({ page, design }) => {
  await design.open(); const node = await edit(page, 'Cancelled'); await node.press('Escape'); await expect(node).toHaveText('Layer 1'); expect(await revision(design)).toBe(1);
  await node.dblclick(); await node.press('Enter'); expect(await revision(design)).toBe(1);
  await node.dblclick(); await node.fill('Confirmed'); await node.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
  await expect(node).toHaveAttribute('contenteditable', 'plaintext-only'); expect(await revision(design)).toBe(1);
  await node.press('End'); await node.evaluate(element => { const data = new DataTransfer(); data.setData('text/plain', '<img src=x onerror=alert(1)>'); data.setData('text/html', '<img src=x onerror=alert(1)>'); element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); });
  await expect(node).toHaveText('Confirmed<img src=x onerror=alert(1)>'); await expect(node.locator('img')).toHaveCount(0);
  await node.press('Control+Enter'); await expect.poll(() => revision(design)).toBe(2); expect(await content(design)).toContain('<img src=x onerror=alert(1)>');
});

for (const source of ['canvas', 'properties'] as const) test(`outer blank click commits ${source} draft once and closes properties`, async ({ page, design }) => {
  await design.open();
  if (source === 'canvas') await edit(page, 'Saved on blank'); else { await target(page).click(); await page.getByLabel('Text content', { exact: true }).fill('Saved on blank'); }
  await page.mouse.click(20, 1000); await expect.poll(() => content(design)).toContain('Saved on blank');
  expect(await revision(design)).toBe(2); await expect(page.getByRole('complementary', { name: 'Design properties' })).toHaveCount(0);
  await expect(target(page)).not.toHaveAttribute('contenteditable');
});

for (const source of ['canvas', 'properties'] as const) test(`unseen concurrent core write rejects stale ${source} draft, refetches latest and permits a fresh edit`, async ({ page, design }) => {
  // Delay the actual transport; core still commits against the real task while the browser has revision 1.
  await page.route('**/events?*', route => route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': held\n\n' }));
  await design.open(); let commits = 0; page.on('request', request => { if (request.url().endsWith('/commands') && request.postDataJSON()?.command === 'transaction apply') commits++; });
  if (source === 'canvas') await edit(page, 'Stale draft'); else { await target(page).click(); await page.getByLabel('Text content', { exact: true }).fill('Stale draft'); }
  const latest = await readBoard(design); (layers(latest)[0]!.component.components as core.JsonValue[]) = [{ type: 'textnode', content: 'Agent latest' }]; await replace(design, latest);
  if (source === 'canvas') await target(page).press('Control+Enter'); else await page.getByLabel('Text content', { exact: true }).press('Control+Enter');
  await expect(page.getByRole('alert')).toContainText(/re-read|revision|conflict/i); await expect(target(page)).toHaveText('Agent latest'); expect(await revision(design)).toBe(2); expect(commits).toBe(1);
  await edit(page, 'Fresh after conflict'); await target(page).press('Enter'); await expect.poll(() => content(design)).toContain('Fresh after conflict'); expect(await revision(design)).toBe(3); expect(commits).toBe(2);
});

for (const source of ['canvas', 'properties'] as const) test(`known canonical refresh discards ${source} draft visibly without overwriting external work`, async ({ page, design }) => {
  await design.open();
  if (source === 'canvas') await edit(page, 'Stale draft'); else { await target(page).click(); await page.getByLabel('Text content', { exact: true }).fill('Stale draft'); }
  const latest = await readBoard(design); layers(latest)[0]!.component.components = [{ type: 'textnode', content: 'External text' }]; await replace(design, latest);
  await expect(target(page)).toHaveText('External text'); await expect(page.getByRole('alert')).toContainText(/draft.*discarded|design changed/i);
  await expect(target(page)).not.toHaveAttribute('contenteditable'); expect(await revision(design)).toBe(2);
  if (source === 'properties') await expect(page.getByLabel('Text content', { exact: true })).toHaveValue('External text');
});

test('containers, locked descendants and hidden text cannot be flattened or edited', async ({ page, design }) => {
  const board = await readBoard(design); const root = rootComponent(board); const children = root.components as core.JsonValue[];
  root.components = [{ tagName: 'section', attributes: { 'data-dc-id': ids[2]! }, style: { padding: '20px' }, components: [children[0]!] }, children[1]!];
  board.nodes.push({ id: ids[2]!, locked: true, hidden: false }); board.nodes[1]!.hidden = true; await replace(design, board); await design.open();
  await target(page).dblclick(); await expect(target(page)).not.toHaveAttribute('contenteditable');
  await target(page, ids[2]!).dblclick({ position: { x: 5, y: 5 } }); await expect(target(page, ids[2]!)).not.toHaveAttribute('contenteditable');
  await expect(page.getByLabel('Text content', { exact: true })).toBeDisabled();
  await target(page, ids[1]!).dispatchEvent('dblclick'); await expect(target(page, ids[1]!)).not.toHaveAttribute('contenteditable');
  expect(await revision(design)).toBe(2); expect((await readBoard(design)).nodes).toHaveLength(3);
});

for (const source of ['canvas', 'properties'] as const) test(`rejected ${source} save restores canonical display and leaves Undo empty`, async ({ page, design }) => {
  await design.open(); await page.route('**/commands', route => route.request().postDataJSON().command === 'transaction apply' ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'NETWORK_ERROR', message: 'Save unavailable' } }) }) : route.continue());
  if (source === 'canvas') { await edit(page, 'Rejected'); await target(page).press('Enter'); } else { await target(page).click(); await page.getByLabel('Text content', { exact: true }).fill('Rejected'); await page.getByLabel('Text content', { exact: true }).press('Tab'); }
  await expect(page.getByRole('alert')).toContainText('Save unavailable'); await expect(target(page)).toHaveText('Layer 1'); expect(await revision(design)).toBe(1);
  await expect(await taskAction(page, 'Undo')).toBeDisabled(); await expect(target(page)).not.toHaveAttribute('contenteditable');
});

test('canvas local dirty indication is visible and Escape restores native editing attributes', async ({ page, design }) => {
  await design.open(); const node = target(page);
  const native = await node.evaluate(element => Object.fromEntries(['style', 'class', 'draggable', 'contenteditable', 'aria-description'].map(key => [key, element.getAttribute(key)])));
  await edit(page, 'Unsaved locally'); await expect(page.getByText('Local text changes', { exact: true })).toBeVisible();
  await expect(node).toHaveAttribute('aria-description', /Enter.*save/);
  await node.press('Escape'); await expect(page.getByText('Local text changes', { exact: true })).toHaveCount(0);
  expect(await node.evaluate(element => Object.fromEntries(['style', 'class', 'draggable', 'contenteditable', 'aria-description'].map(key => [key, element.getAttribute(key)])))).toEqual(native);
  expect(await revision(design)).toBe(1);
});

test('Properties Escape cancels preview, noop and IME confirmation do not submit', async ({ page, design }) => {
  await design.open(); await target(page).click(); const field = page.getByLabel('Text content', { exact: true });
  await field.fill('Temporary'); await field.press('Escape'); await expect(target(page)).toHaveText('Layer 1'); await expect(field).toHaveValue('Layer 1'); await field.press('Tab'); expect(await revision(design)).toBe(1);
  await field.fill('Layer 1'); await field.press('Control+Enter'); expect(await revision(design)).toBe(1);
  await field.fill('Composed'); await field.dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true }); expect(await revision(design)).toBe(1); await expect(field).toHaveValue('Composed');
  await field.press('Control+Enter'); await expect.poll(() => revision(design)).toBe(2);
});

test('canonical reorder retires the old editable body and editing resumes in the single mounted editor', async ({ page, design }) => {
  await design.open(); await edit(page, 'Discard on reorder');
  await target(page).evaluate(element => { (window.parent as unknown as { retired: Element }).retired = element; });
  const manifest = await core.readTask(design.project, design.taskId); const variant = manifest.variants[0]!;
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: manifest.taskRevision, operations: [{ type: 'artboard.reorder', variantId: variant.id, artboardIds: variant.artboards.map(board => board.id).reverse() }] });
  await expect(page.getByRole('alert')).toContainText(/draft.*discarded/i); await expect(target(page)).toHaveText('Layer 1');
  expect(await page.evaluate(() => { const retired = (window as unknown as { retired: Element }).retired; retired.dispatchEvent(new Event('blur')); return retired.getAttribute('contenteditable'); })).toBeNull();
  await expect(page.locator('.gjs-editor')).toHaveCount(1); expect(await revision(design)).toBe(2);
  await edit(page, 'After reorder'); await target(page).press('Enter'); await expect.poll(() => content(design)).toContain('After reorder'); expect(await revision(design)).toBe(3);
});

test('commit while a known canonical refresh is loading reports discarded draft without a write', async ({ page, design }) => {
  await design.open(); await edit(page, 'Stale while refreshing');
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }); let reading = false;
  await page.route('**/manifest', async route => { reading = true; await held; await route.continue(); });
  const latest = await readBoard(design); layers(latest)[1]!.component.style = { color: 'red' }; await replace(design, latest);
  try { await expect.poll(() => reading).toBe(true); await target(page).press('Control+Enter'); await expect(page.getByRole('alert')).toContainText(/draft.*discarded|refresh/i); }
  finally { release(); }
  await expect(target(page)).toHaveText('Layer 1'); expect(await revision(design)).toBe(2);
});

for (const source of ['canvas', 'properties'] as const) test(`${source} submitted preview stays visible while the real transaction is in flight`, async ({ page, design }) => {
  await design.open(); let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }); let submitted = 0;
  await page.route('**/commands', async route => { if (route.request().postDataJSON().command === 'transaction apply') { submitted++; await held; } await route.continue(); });
  if (source === 'canvas') { await edit(page, 'Keep submitted preview'); await target(page).press('Enter'); }
  else { await target(page).click(); await page.getByLabel('Text content', { exact: true }).fill('Keep submitted preview'); await page.getByLabel('Text content', { exact: true }).press('Control+Enter'); }
  try {
    await expect.poll(() => submitted).toBe(1); expect(await revision(design)).toBe(1); await expect(target(page)).toHaveText('Keep submitted preview');
    if (source === 'properties') await expect(page.getByLabel('Text content', { exact: true })).toHaveValue('Keep submitted preview');
    await page.mouse.click(20, 1000); await expect(page.getByRole('complementary', { name: 'Design properties' })).toHaveCount(0); await expect(target(page)).toHaveText('Keep submitted preview');
  } finally { release(); await expect.poll(() => revision(design)).toBe(2); }
  await expect.poll(() => revision(design)).toBe(2); expect(submitted).toBe(1); await expect(target(page)).toHaveText('Keep submitted preview');
  await (await taskAction(page, 'Undo')).click(); await expect(target(page)).toHaveText('Layer 1'); await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});

test('unrelated known revision clears the Properties draft even when its board identity is unchanged', async ({ page, design }) => {
  await design.open(); await target(page).click(); const field = page.getByLabel('Text content', { exact: true }); await field.fill('Stale after rename');
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'task.rename', name: 'Agent title' }] });
  await expect(page.getByRole('alert')).toContainText(/draft.*discarded/i); await expect(field).toHaveValue('Layer 1'); await expect(target(page)).toHaveText('Layer 1');
  await field.press('Tab'); expect(await revision(design)).toBe(2);
});

test('Shift-click and mouse selection inside inline editing remain native text gestures', async ({ page, design }) => {
  await design.open(); const node = await edit(page, 'Select this text');
  await node.click({ modifiers: ['Shift'], position: { x: 30, y: 10 } });
  await expect(node).toHaveAttribute('contenteditable', 'plaintext-only'); await expect(node).toHaveText('Select this text'); expect(await revision(design)).toBe(1);
  await node.press('Escape'); await expect(node).toHaveText('Layer 1');
});

for (const action of ['noop', 'input'] as const) test(`inline ${action} preserves authored spaces and plain character case under text-transform`, async ({ page, design }) => {
  const board = await readBoard(design); const leaf = layers(board)[0]!.component;
  leaf.components = [{ type: 'textnode', content: 'Mixed  Case' }]; leaf.style = { ...(leaf.style as Record<string, core.JsonValue>), 'text-transform': 'uppercase' }; await replace(design, board);
  await design.open(); const node = target(page); await node.dblclick(); await expect(node).toHaveAttribute('contenteditable', 'plaintext-only');
  if (action === 'input') { await node.fill('Typed  lower Case'); await node.press('Control+Enter'); await expect.poll(() => revision(design)).toBe(3); }
  else { await node.blur(); await expect(node).not.toHaveAttribute('contenteditable'); await expect(page.getByRole('status')).toHaveText('saved'); expect(await revision(design)).toBe(2); }
  expect(layers(await readBoard(design))[0]!.component.components).toEqual([{ type: 'textnode', content: action === 'input' ? 'Typed  lower Case' : 'Mixed  Case' }]);
});
