import { test, expect, core } from './fixture.js';
test.setTimeout(15000);

async function source(design: { project: core.ProjectContext; taskId: string; artboard: core.ArtboardDocumentV1; open: () => Promise<void> }, html: string) {
  const board = core.importArtboardHtml({ html, id: design.artboard.id, name: 'Source', semanticSlot: 'page', width: 800, height: 600 });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: board }] });
  await design.open(); return board.nodes[0]!.id;
}

for (const action of ['duplicate', 'paste'] as const) test(`legal inline important declarations survive ${action}`, async ({ page, design }) => {
  const id = await source(design, '<section style="font-size:20px!important;color:blue!important"><span>Target</span></section>');
  await page.locator(`[data-layer-id="${id}"]`).click();
  if (action === 'duplicate') await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  else { await page.getByRole('button', { name: 'Copy', exact: true }).click(); await page.getByRole('button', { name: /^Second/ }).click(); await page.getByRole('button', { name: 'Paste', exact: true }).click(); }
  const target = page.frameLocator('.gjs-frame').getByText('Target', { exact: true }).last().locator('..');
  await expect(target).not.toHaveAttribute('data-dc-id', id, { timeout: 1500 });
  await expect(target).toHaveCSS('font-size', '20px'); await expect(target).toHaveCSS('color', 'rgb(0, 0, 255)');
  expect(await target.evaluate(element => (element as HTMLElement).style.getPropertyPriority('color'))).toBe('important');
});

for (const [declarations, expected] of [
  ['font:20px serif;font-size:30px', '30px'], ['font-size:30px;font:20px serif', '20px'],
  ['font:20px serif!important;font-size:30px', '20px'], ['font:20px serif;font-size:30px!important', '30px'],
  ['font-size:30px!important;font:20px serif', '30px'], ['font-size:30px!important;font:20px serif!important', '20px'],
] as const) test(`inline font cascade remains ${expected}: ${declarations}`, async ({ page, design }) => {
  const id = await source(design, `<section style="${declarations}"><span>Target</span></section>`);
  const original = page.frameLocator('.gjs-frame').getByText('Target', { exact: true }).locator('..'); await expect(original).toHaveCSS('font-size', expected);
  await page.locator(`[data-layer-id="${id}"]`).click(); await page.getByRole('button', { name: 'Copy', exact: true }).click(); await page.getByRole('button', { name: /^Second/ }).click(); await page.getByRole('button', { name: 'Paste', exact: true }).click();
  const target = page.frameLocator('.gjs-frame').getByText('Target', { exact: true }).locator('..'); await expect(target).toHaveCSS('font-size', expected);
});

for (const action of ['duplicate', 'paste'] as const) for (const [variables, value, expected] of [
  ['body{--size:2em}', 'var(--size)', '40px'],
  ['body{--size:2rem}', 'var(--size)', '20px'],
  ['.target{--size:2em}', 'var(--size)', '40px'],
  ['body{--size:150%}', 'var(--size)', '30px'],
  ['body{--alias:var(--size);--size:2em}', 'var(--alias)', '40px'],
  ['body{--a:var(--b);--b:var(--a)}', 'var(--a,2em)', '40px'],
] as const) test(`${action} preserves variable font context ${variables}`, async ({ page, design }) => {
  const id = await source(design, `<style>html{font-size:10px}body{font-size:20px}${variables}.target{font-size:${value}}.child{font-size:50%}.target:hover{color:green}</style><section class="target"><span class="child">Target</span></section>`);
  const original = page.frameLocator('.gjs-frame').getByText('Target', { exact: true }).locator('..'); await expect(original).toHaveCSS('font-size', expected);
  await page.locator(`[data-layer-id="${id}"]`).click();
  if (action === 'duplicate') await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  else { await page.getByRole('button', { name: 'Copy', exact: true }).click(); await page.getByRole('button', { name: /^Second/ }).click(); await page.getByRole('button', { name: 'Paste', exact: true }).click(); }
  const child = page.frameLocator('.gjs-frame').getByText('Target', { exact: true }).last(); const target = child.locator('..'); await expect(target).not.toHaveAttribute('data-dc-id', id); await expect(target).toHaveCSS('font-size', expected);
  const copiedId = await target.getAttribute('data-dc-id'); await page.locator(`[data-layer-id="${copiedId}"]`).click();
  await page.getByLabel('Font size', { exact: true }).fill('60px'); await page.getByLabel('Font size', { exact: true }).press('Tab'); await expect(child).toHaveCSS('font-size', '30px');
});

for (const paint of ['body{fill:currentColor;fill:not-a-paint}', String.raw`body{f\69ll:CURRENTCOLOR;fill:not-a-paint}`, 'body{fill:currentColor!important;fill:not-a-paint!important}', '@layer a,b;@layer a{body{fill:currentColor!important;fill:not-a-paint!important}}@layer b{body{fill:red!important}}']) test(`ignores invalid paint when preserving currentColor: ${paint}`, async ({ page, design }) => {
  const id = await source(design, `<style>${paint}.target{color:blue}.target:hover{color:green}</style><section class="target"><span>Target</span></section>`);
  await page.locator(`[data-layer-id="${id}"]`).click(); await page.getByRole('button', { name: 'Copy', exact: true }).click(); await page.getByRole('button', { name: /^Second/ }).click(); await page.getByRole('button', { name: 'Paste', exact: true }).click();
  const child = page.frameLocator('.gjs-frame').getByText('Target', { exact: true }); const target = child.locator('..'); await target.hover(); await expect(child).toHaveCSS('fill', 'rgb(0, 128, 0)');
  const copiedId = await target.getAttribute('data-dc-id'); await page.locator(`[data-layer-id="${copiedId}"]`).click(); await page.getByLabel('Text color', { exact: true }).fill('purple'); await page.getByLabel('Text color', { exact: true }).press('Tab'); await expect(child).toHaveCSS('fill', 'rgb(128, 0, 128)');
});

for (const unit of ['px', 'rem', 'em'] as const) test(`internal ${unit} variables remain live after paste`, async ({ page, design }) => {
  const base = unit === 'px' ? '20px' : unit === 'rem' ? '2rem' : '1em'; const hover = unit === 'px' ? '30px' : unit === 'rem' ? '3rem' : '1.5em';
  const id = await source(design, `<style>html{font-size:10px}.target{font-size:20px}.child{--size:${base};font-size:var(--size)}.child:hover{--size:${hover}}</style><section class="target"><span class="child">Target</span></section>`);
  await page.locator(`[data-layer-id="${id}"]`).click(); await page.getByRole('button', { name: 'Copy', exact: true }).click(); await page.getByRole('button', { name: /^Second/ }).click(); await page.getByRole('button', { name: 'Paste', exact: true }).click();
  const child = page.frameLocator('.gjs-frame').getByText('Target', { exact: true }); await expect(child).toHaveCSS('font-size', '20px'); await child.hover(); await expect(child).toHaveCSS('font-size', '30px');
});
