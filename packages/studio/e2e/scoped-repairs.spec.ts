import { readFile } from 'node:fs/promises';
import { runtimeToken } from '../../server/src/runtime.js';
import { futureAssetTask } from '../../../test/fixtures/future-task.js';
import { png } from '../../../test/fixtures/assets.js';
import { test, expect, core } from './fixture.js';
test.setTimeout(20000);

for (const nested of [false, true]) test(`Studio renders a future ${nested ? 'all-nested' : 'asset-only'} task read-only and serves its validated image without writes`, async ({ page, design }) => {
  const future = await futureAssetTask(design.project, design.taskId, design.artboard, nested);
  const opening = await fetch(`${design.origin}/internal/open`, { method: 'POST', headers: { authorization: `Bearer ${await runtimeToken(design.project)}`, 'content-type': 'application/json' }, body: JSON.stringify({ taskId: design.taskId }) });
  expect(opening.status).toBe(200); await page.goto((await opening.json() as { url: string }).url);
  await expect(page.getByRole('alert')).toHaveText(/newer schema.*upgrade.*read-only/i); await expect(page.locator('.gjs-editor')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  const staticFrame = page.frameLocator('iframe[title="Read-only: Page"]'); await expect(staticFrame.locator(`[data-dc-id="${design.artboard.nodes[0]!.id}"]`)).toHaveCSS('background-image', new RegExp(`/assets/${future.hash}`));
  const asset = await page.request.get(`${design.origin}/assets/${future.hash}`); expect(asset.status()).toBe(200); expect(await asset.body()).toEqual(png);
  expect(await readFile(future.path, 'utf8')).toBe(future.bytes);
  for (const cache of future.projections) expect(await readFile(cache.path)).toEqual(cache.bytes);
  for (const object of future.objects) expect(await core.getObject(future.task, object.object)).toEqual(object.bytes);
});

for (const [name, css, initial, hovered, variable] of [
  ['local em', '.target{--size:2em;font-size:var(--size)}.target:hover{--size:3em}', '40px', '60px', '--size'],
  ['inherited em', 'body{--size:2em}.target{font-size:var(--size)}.target:hover{--size:3em}', '40px', '60px', '--size'],
  ['inherited alias', 'body{--size:2em;--alias:var(--size)}.target{font-size:var(--alias)}.target:hover{--alias:3em}', '40px', '60px', '--alias'],
  ['fallback', '.target{font-size:var(--missing,2em)}.target:hover{--missing:3em}', '40px', '60px', '--missing'],
  ['cycle fallback', 'body{--a:var(--b);--b:var(--a)}.target{font-size:var(--a,2em)}.target:hover{--a:3em}', '40px', '60px', '--a'],
  ['local rem', '.target{--size:2rem;font-size:var(--size)}.target:hover{--size:3rem}', '20px', '30px', '--size'],
  ['inherited percent', 'body{--size:150%}.target{font-size:var(--size)}.target:hover{--size:200%}', '30px', '40px', '--size'],
] as const) test(`same-parent Duplicate keeps ${name} consumer live after commit/reload/authenticated projection`, async ({ page, design }) => {
  const board = core.importArtboardHtml({ html: `<style>html{font-size:10px}body{font-size:20px}${css}</style><section class="target"><span>Target</span></section>`, id: design.artboard.id, name: 'Live duplicate', semanticSlot: 'page', width: 800, height: 600 });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: board }] }); await design.open();
  const id = board.nodes[0]!.id; await page.locator(`[data-layer-id="${id}"]`).click(); await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  const copied = page.frameLocator('.gjs-frame').getByText('Target', { exact: true }).last().locator('..'); await expect(copied).not.toHaveAttribute('data-dc-id', id); await expect(copied).toHaveCSS('font-size', initial);
  const copiedId = (await copied.getAttribute('data-dc-id'))!;
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(3); await expect(page.getByRole('status')).toHaveText('saved');
  await page.reload(); await expect(page.locator('.gjs-editor')).toHaveCount(1); await expect(page.frameLocator('.gjs-frame').locator(`[data-dc-id="${copiedId}"]`)).toHaveCSS('font-size', initial);
  await page.goto(`${design.origin}/tasks/${design.taskId}/artboards/${board.id}/projection`);
  const original = page.locator(`[data-dc-id="${id}"]`); const duplicate = page.locator(`[data-dc-id="${copiedId}"]`);
  await expect(original).toHaveCSS('font-size', initial); await expect(duplicate).toHaveCSS('font-size', initial);
  await original.hover(); await expect(original).toHaveCSS('font-size', hovered); await duplicate.hover();
  expect(await duplicate.evaluate((element, name) => getComputedStyle(element).getPropertyValue(name).trim(), variable)).toMatch(/^(?:3em|3rem|30px|200%)$/);
  await expect(duplicate).toHaveCSS('font-size', hovered);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(3);
});

for (const [name, direction, flex, alignment, firstX, firstY, otherX, otherY] of [
  ['Column RTL right', 'rtl', 'column', 'right', 500, 0, 420, 30],
  ['Column RTL left', 'rtl', 'column', 'left', 0, 0, 0, 30],
  ['Column LTR right', 'ltr', 'column', 'right', 500, 0, 420, 30],
  ['Column LTR left', 'ltr', 'column', 'left', 0, 0, 0, 30],
  ['Row RTL right', 'rtl', 'row', 'right', 500, 0, 320, 0],
  ['Row RTL left', 'rtl', 'row', 'left', 180, 0, 0, 0],
  ['Column-reverse RTL bottom', 'rtl', 'column-reverse', 'bottom', 500, 170, 420, 140],
  ['Column-reverse RTL top', 'rtl', 'column-reverse', 'top', 500, 30, 420, 0],
  ['Row RTL bottom', 'rtl', 'row', 'bottom', 500, 170, 320, 170],
  ['Row RTL top', 'rtl', 'row', 'top', 500, 0, 320, 0],
] as const) test(`physical ${name} alignment persists through save/reload/static projection`, async ({ page, design }) => {
  const board = core.importArtboardHtml({ html: `<style>.parent{position:relative;width:600px;height:200px;display:flex;flex-direction:${flex};direction:${direction}}.a{width:100px;height:30px}.b{width:180px;height:30px}</style><section class="parent"><div class="a">First</div><div class="b">Other</div></section>`, id: design.artboard.id, name: 'Physical align', semanticSlot: 'page', width: 800, height: 600 });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: board }] }); await design.open();
  const [, firstId, otherId] = board.nodes.map(node => node.id);
  for (let index = 0; index < 3; index++) await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
  await page.locator(`[data-layer-id="${firstId}"]`).click(); await page.locator(`[data-layer-id="${otherId}"]`).click({ modifiers: ['Shift'] }); await page.getByLabel('Align / distribute').selectOption(alignment);
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(3); await expect(page.getByRole('status')).toHaveText('saved');
  if (name === 'Column RTL left') {
    await expect.poll(() => page.frameLocator('.gjs-frame').locator(`[data-dc-id="${otherId}"]`).evaluate(element => (element as HTMLElement).offsetLeft)).toBe(0);
    await page.getByRole('button', { name: 'Undo', exact: true }).click(); await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(4);
    await expect.poll(() => page.frameLocator('.gjs-frame').locator(`[data-dc-id="${otherId}"]`).evaluate(element => (element as HTMLElement).offsetLeft)).toBe(420);
    await page.getByRole('button', { name: 'Redo', exact: true }).click(); await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(5);
  }
  await page.reload(); await expect(page.locator('.gjs-editor')).toHaveCount(1);
  const box = (element: Element) => ({ x: (element as HTMLElement).offsetLeft, y: (element as HTMLElement).offsetTop });
  await expect.poll(() => page.frameLocator('.gjs-frame').locator(`[data-dc-id="${firstId}"]`).evaluate(box)).toEqual({ x: firstX, y: firstY });
  expect(await page.frameLocator('.gjs-frame').locator(`[data-dc-id="${otherId}"]`).evaluate(box)).toEqual({ x: otherX, y: otherY });
  await page.goto(`${design.origin}/tasks/${design.taskId}/artboards/${board.id}/projection`);
  expect(await page.locator(`[data-dc-id="${firstId}"]`).evaluate(box)).toEqual({ x: firstX, y: firstY }); expect(await page.locator(`[data-dc-id="${otherId}"]`).evaluate(box)).toEqual({ x: otherX, y: otherY });
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(name === 'Column RTL left' ? 5 : 3);
});

for (const [name, direction, alignment, firstX, firstY, otherX, otherY] of [
  ['Grid RTL right', 'rtl', 'right', 500, 0, 120, 0],
  ['Grid RTL left', 'rtl', 'left', 300, 0, 0, 0],
  ['Grid LTR right', 'ltr', 'right', 200, 0, 420, 0],
  ['Grid LTR left', 'ltr', 'left', 0, 0, 300, 0],
  ['Grid RTL bottom', 'rtl', 'bottom', 500, 170, 120, 170],
  ['Grid RTL top', 'rtl', 'top', 500, 0, 120, 0],
] as const) test(`physical ${name} alignment persists through save/reload/static projection`, async ({ page, design }) => {
  const board = core.importArtboardHtml({ html: `<style>.parent{position:relative;width:600px;height:200px;display:grid;grid-template-columns:repeat(2,300px);grid-auto-rows:200px;direction:${direction}}.a{width:100px;height:30px}.b{width:180px;height:30px}</style><section class="parent"><div class="a">First</div><div class="b">Other</div></section>`, id: design.artboard.id, name: 'Physical grid align', semanticSlot: 'page', width: 800, height: 600 });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: board }] }); await design.open();
  const [, firstId, otherId] = board.nodes.map(node => node.id);
  for (let index = 0; index < 3; index++) await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
  await page.locator(`[data-layer-id="${firstId}"]`).click(); await page.locator(`[data-layer-id="${otherId}"]`).click({ modifiers: ['Shift'] }); await page.getByLabel('Align / distribute').selectOption(alignment);
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(3); await expect(page.getByRole('status')).toHaveText('saved');
  if (name === 'Grid RTL left') {
    await expect.poll(() => page.frameLocator('.gjs-frame').locator(`[data-dc-id="${firstId}"]`).evaluate(element => (element as HTMLElement).offsetLeft)).toBe(300);
    await page.getByRole('button', { name: 'Undo', exact: true }).click(); await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(4);
    await expect.poll(() => page.frameLocator('.gjs-frame').locator(`[data-dc-id="${firstId}"]`).evaluate(element => (element as HTMLElement).offsetLeft)).toBe(500);
    await page.getByRole('button', { name: 'Redo', exact: true }).click(); await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(5);
  }
  await page.reload(); await expect(page.locator('.gjs-editor')).toHaveCount(1);
  const box = (element: Element) => ({ x: (element as HTMLElement).offsetLeft, y: (element as HTMLElement).offsetTop });
  await expect.poll(() => page.frameLocator('.gjs-frame').locator(`[data-dc-id="${firstId}"]`).evaluate(box)).toEqual({ x: firstX, y: firstY });
  expect(await page.frameLocator('.gjs-frame').locator(`[data-dc-id="${otherId}"]`).evaluate(box)).toEqual({ x: otherX, y: otherY });
  await page.goto(`${design.origin}/tasks/${design.taskId}/artboards/${board.id}/projection`);
  expect(await page.locator(`[data-dc-id="${firstId}"]`).evaluate(box)).toEqual({ x: firstX, y: firstY }); expect(await page.locator(`[data-dc-id="${otherId}"]`).evaluate(box)).toEqual({ x: otherX, y: otherY });
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(name === 'Grid RTL left' ? 5 : 3);
});
