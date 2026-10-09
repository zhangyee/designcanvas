import { test, expect, core } from './fixture.js';
const fixtureTree = (document: core.ArtboardDocumentV1) => {
  const parent = crypto.randomUUID(); const child = crypto.randomUUID(); const grandchild = crypto.randomUUID(); const own = crypto.randomUUID();
  document.projectData.pages = [{ component: { type: 'wrapper', components: [{ tagName: 'section', attributes: { 'data-dc-id': parent, class: 'parent' }, components: [
    { tagName: 'div', attributes: { 'data-dc-id': child, class: 'child' }, components: [{ type: 'textnode', content: 'Inherited' }, { tagName: 'span', attributes: { 'data-dc-id': grandchild, class: 'grandchild' }, components: [{ type: 'textnode', content: 'Grandchild' }] }] },
    { tagName: 'div', attributes: { 'data-dc-id': own, class: 'own' }, components: [{ type: 'textnode', content: 'Own' }] },
  ] }] } }];
  document.nodes = [parent, child, grandchild, own].map(id => ({ id, hidden: false, locked: false })); return { parent, child, grandchild, own };
};
for (const action of ['duplicate', 'paste']) test(`${action} keeps internal inheritance live across hover and Inspector edits`, async ({ page, design }) => {
  const document = structuredClone(design.artboard); const ids = fixtureTree(document);
  document.projectData.styles = '.parent{color:blue;font-size:20px}.parent:hover{color:red;font-size:40px}.own{color:purple;font-size:10px}';
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] }); await design.open();
  await page.locator(`[data-layer-id="${ids.parent}"]`).click();
  if (action === 'duplicate') await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  else { await page.getByRole('button', { name: 'Copy', exact: true }).click(); await page.getByRole('button', { name: /^Second/ }).click(); await page.getByRole('button', { name: 'Paste', exact: true }).click(); }
  const frame = page.frameLocator('.gjs-frame'); const grandchild = frame.getByText('Grandchild', { exact: true }).last(); const child = grandchild.locator('..'); const parent = child.locator('..'); const own = frame.getByText('Own', { exact: true }).last();
  await expect(parent).not.toHaveAttribute('data-dc-id', ids.parent); await expect(page.getByRole('status')).toHaveText('saved');
  await parent.hover(); await expect(child).toHaveCSS('color', 'rgb(255, 0, 0)'); await expect(grandchild).toHaveCSS('font-size', '40px'); await expect(own).toHaveCSS('color', 'rgb(128, 0, 128)'); await expect(own).toHaveCSS('font-size', '10px');
  const copiedId = await parent.getAttribute('data-dc-id'); await page.locator(`[data-layer-id="${copiedId}"]`).click();
  await page.getByLabel('Text color', { exact: true }).fill('green'); await page.getByLabel('Text color', { exact: true }).press('Tab'); await expect(child).toHaveCSS('color', 'rgb(0, 128, 0)');
  await page.getByLabel('Font size', { exact: true }).fill('30px'); await page.getByLabel('Font size', { exact: true }).press('Tab'); await expect(child).toHaveCSS('font-size', '30px'); await expect(grandchild).toHaveCSS('font-size', '30px'); await expect(own).toHaveCSS('font-size', '10px');
});
for (const source of ['body{fill:currentColor}', String.raw`body{f\69ll:CURRENTCOLOR}`, 'body{--ink:currentColor;fill:var(--ink)}', 'html{fill:currentColor}body{fill:inherit}', 'body{fill:red}body{fill:currentColor!important}', '@layer first,second;@layer first{body{fill:currentColor!important}}@layer second{body{fill:red!important}}']) test(`boundary keeps currentColor provenance: ${source}`, async ({ page, design }) => {
  const document = structuredClone(design.artboard); const ids = fixtureTree(document);
  document.projectData.styles = `${source}body{stroke:red}.parent{color:blue}.child{color:red}.child:hover{color:green}.own{fill:blue!important}`;
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] }); await design.open();
  const sourceChild = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids.child}"]`); await sourceChild.hover(); await expect(sourceChild).toHaveCSS('fill', 'rgb(0, 128, 0)');
  await page.locator(`[data-layer-id="${ids.parent}"]`).click(); await page.getByRole('button', { name: 'Copy', exact: true }).click(); await page.getByRole('button', { name: /^Second/ }).click(); await page.getByRole('button', { name: 'Paste', exact: true }).click();
  const frame = page.frameLocator('.gjs-frame'); const child = frame.getByText('Grandchild', { exact: true }).locator('..'); await expect(child).not.toHaveAttribute('data-dc-id', ids.child); await expect(page.getByRole('status')).toHaveText('saved');
  await child.hover(); await expect(child).toHaveCSS('fill', 'rgb(0, 128, 0)'); await expect(child).toHaveCSS('stroke', 'rgb(255, 0, 0)'); await expect(frame.getByText('Own', { exact: true })).toHaveCSS('fill', 'rgb(0, 0, 255)');
  const copiedId = await child.getAttribute('data-dc-id'); await page.locator(`[data-layer-id="${copiedId}"]`).click(); await page.getByLabel('Text color', { exact: true }).fill('purple'); await page.getByLabel('Text color', { exact: true }).press('Tab'); await expect(child).toHaveCSS('fill', 'rgb(128, 0, 128)'); await expect(child).toHaveCSS('stroke', 'rgb(255, 0, 0)');
});
for (const [unit, childSize, hoveredSize] of [['em', '20px', '30px'], ['rem', '20px', '20px']] as const) test(`copy preserves external font context with ${unit} and percent descendants`, async ({ page, design }) => {
  const document = structuredClone(design.artboard); const ids = fixtureTree(document);
  document.projectData.styles = `html{font-size:10px}body{font-size:20px}.parent{font-size:2em}.parent:hover{font-size:3em}.child{font-size:${unit === 'em' ? '50%' : '2rem'}}`;
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] }); await design.open();
  await page.locator(`[data-layer-id="${ids.parent}"]`).click(); await page.getByRole('button', { name: 'Copy', exact: true }).click(); await page.getByRole('button', { name: /^Second/ }).click(); await page.getByRole('button', { name: 'Paste', exact: true }).click();
  const child = page.frameLocator('.gjs-frame').getByText('Grandchild', { exact: true }).locator('..'); const parent = child.locator('..'); await expect(parent).not.toHaveAttribute('data-dc-id', ids.parent); await expect(page.getByRole('status')).toHaveText('saved');
  await expect(parent).toHaveCSS('font-size', '40px'); await expect(child).toHaveCSS('font-size', childSize); await parent.hover(); await expect(parent).toHaveCSS('font-size', '60px'); await expect(child).toHaveCSS('font-size', hoveredSize);
});
for (const [lineHeight, expected] of [['1.5', '60px'], ['150%', '30px'], ['1.5em', '30px'], ['normal', 'normal']] as const) test(`boundary preserves ${lineHeight} line-height inheritance`, async ({ page, design }) => {
  const document = structuredClone(design.artboard); const ids = fixtureTree(document); document.projectData.styles = `body{font-size:20px;line-height:${lineHeight}}.parent{font-size:40px}`;
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] }); await design.open();
  await page.locator(`[data-layer-id="${ids.parent}"]`).click(); await page.getByRole('button', { name: 'Copy', exact: true }).click(); await page.getByRole('button', { name: /^Second/ }).click(); await page.getByRole('button', { name: 'Paste', exact: true }).click();
  const grandchild = page.frameLocator('.gjs-frame').getByText('Grandchild', { exact: true }); await expect(grandchild).not.toHaveAttribute('data-dc-id', ids.grandchild); await expect(grandchild).toHaveCSS('line-height', expected);
});
test('boundary conversion preserves later declarations in the same rule', async ({ page, design }) => {
  const document = structuredClone(design.artboard); const ids = fixtureTree(document); document.projectData.styles = 'body{color:green;font-size:20px}.parent{font-size:2em;font-size:20px;color:inherit;color:blue}';
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] }); await design.open();
  await page.locator(`[data-layer-id="${ids.parent}"]`).click(); await page.getByRole('button', { name: 'Copy', exact: true }).click(); await page.getByRole('button', { name: /^Second/ }).click(); await page.getByRole('button', { name: 'Paste', exact: true }).click();
  const parent = page.frameLocator('.gjs-frame').getByText('Grandchild', { exact: true }).locator('../..'); await expect(parent).not.toHaveAttribute('data-dc-id', ids.parent);
  await expect(parent).toHaveCSS('font-size', '20px'); await expect(parent).toHaveCSS('color', 'rgb(0, 0, 255)');
});
test('boundary defaults do not replace a heading native font declaration', async ({ page, design }) => {
  const document = structuredClone(design.artboard); const ids = fixtureTree(document);
  const root = (document.projectData.pages as { component: { components: Record<string, core.JsonValue>[] } }[])[0]!.component.components[0]!; root.tagName = 'h1';
  document.projectData.styles = 'body{font-size:20px}.parent:hover{font-size:3em}';
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] }); await design.open();
  await expect(page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids.parent}"]`)).toHaveCSS('font-size', '40px');
  await page.locator(`[data-layer-id="${ids.parent}"]`).click(); await page.getByRole('button', { name: 'Copy', exact: true }).click(); await page.getByRole('button', { name: /^Second/ }).click(); await page.getByRole('button', { name: 'Paste', exact: true }).click();
  const parent = page.frameLocator('.gjs-frame').getByText('Grandchild', { exact: true }).locator('../..'); await expect(parent).not.toHaveAttribute('data-dc-id', ids.parent);
  await expect(parent).toHaveCSS('font-size', '40px'); await expect(parent).toHaveCSS('font-weight', '700'); await parent.hover(); await expect(parent).toHaveCSS('font-size', '60px');
});
test('font shorthand inherit keeps all external font inputs', async ({ page, design }) => {
  const document = structuredClone(design.artboard); const ids = fixtureTree(document); document.projectData.styles = 'body{font-family:Georgia;font-size:20px;font-weight:700;line-height:1.5}.parent{font:inherit}';
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] }); await design.open();
  await page.locator(`[data-layer-id="${ids.parent}"]`).click(); await page.getByRole('button', { name: 'Copy', exact: true }).click(); await page.getByRole('button', { name: /^Second/ }).click(); await page.getByRole('button', { name: 'Paste', exact: true }).click();
  const parent = page.frameLocator('.gjs-frame').getByText('Grandchild', { exact: true }).locator('../..'); await expect(parent).not.toHaveAttribute('data-dc-id', ids.parent);
  await expect(parent).toHaveCSS('font-family', 'Georgia'); await expect(parent).toHaveCSS('font-weight', '700'); await expect(parent).toHaveCSS('font-size', '20px'); await expect(parent).toHaveCSS('line-height', '30px');
});
