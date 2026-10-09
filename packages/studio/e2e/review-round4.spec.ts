import { test, expect, ids, core } from './fixture.js';
const rootOf = (document: core.ArtboardDocumentV1) => (document.projectData.pages as { component: { components: core.JsonValue[] } }[])[0]!.component;
test('duplicate preserves source adjacent-sibling appearance after insertion', async ({ page, design }) => {
  const document = structuredClone(design.artboard); const root = rootOf(document);
  const lead = root.components[0] as Record<string, core.JsonValue>; const card = root.components[1] as Record<string, core.JsonValue>;
  lead.attributes = { 'data-dc-id': ids[0]!, class: 'lead' }; card.attributes = { 'data-dc-id': ids[1]!, class: 'card' };
  document.projectData.styles = '.lead + .card{background:rgb(12,34,56)}';
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] });
  await design.open(); await page.getByRole('button', { name: 'Layer 2', exact: true }).click(); await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  const copy = page.frameLocator('.gjs-frame').locator('[data-dc-id]').last(); await expect(copy).not.toHaveAttribute('data-dc-id', ids[1]!);
  await expect(copy).toHaveCSS('background-color', 'rgb(12, 34, 56)');
});
for (const selector of [':is(.parent > .card:hover)', ':where(.parent > .card:hover)', ':not(:not(.parent > .card:hover))', ':is(.missing,:where(.parent > .card:not(:not(:hover))))']) for (const destination of ['container', 'artboard']) test(`${selector} stays dynamic after paste into ${destination}`, async ({ page, design }) => {
  const document = structuredClone(design.artboard); const root = rootOf(document); const parentId = crypto.randomUUID(); const targetId = crypto.randomUUID();
  const card = root.components[0] as Record<string, core.JsonValue>; card.attributes = { 'data-dc-id': ids[0]!, class: 'card' };
  root.components = [{ tagName: 'div', attributes: { 'data-dc-id': parentId, class: 'parent' }, components: [card] }, { tagName: 'div', attributes: { 'data-dc-id': targetId }, style: { width: '300px', height: '300px' }, components: [] }];
  document.nodes = [document.nodes[0]!, ...[parentId, targetId].map(id => ({ id, hidden: false, locked: false }))];
  document.projectData.styles = `@media(min-width:300px){${selector}{background:rgb(12,34,56)}}`;
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] });
  await design.open(); await page.getByRole('button', { name: 'Layer 1', exact: true }).click(); await page.getByRole('button', { name: 'Copy', exact: true }).click();
  if (destination === 'artboard') await page.getByRole('button', { name: /^Second/ }).click();
  else { await page.locator(`[data-layer-id="${targetId}"]`).click(); await page.getByRole('button', { name: 'Enter container', exact: true }).click(); }
  await page.getByRole('button', { name: 'Paste', exact: true }).click(); const copy = page.frameLocator('.gjs-frame').locator('[data-dc-id]').last();
  await expect(copy).toHaveText('Layer 1'); await expect(copy).not.toHaveAttribute('data-dc-id', ids[0]!); await expect(page.getByRole('status')).toHaveText('saved');
  await expect(copy).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)'); await copy.hover(); await expect(copy).toHaveCSS('background-color', 'rgb(12, 34, 56)');
  await page.getByRole('button', { name: 'Copy', exact: true }).hover(); await expect(copy).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});
for (const html of ['static', 'relative']) for (const body of ['static', 'relative']) for (const scroll of [0, 100]) test(`ungroup keeps document coordinates with html ${html}, body ${body}, scroll ${scroll}`, async ({ page, design }) => {
  const document = structuredClone(design.artboard); const root = rootOf(document); const groupId = crypto.randomUUID();
  root.components = [{ tagName: 'div', attributes: { 'data-dc-id': groupId }, style: { position: 'relative', left: '20px', top: '150px' }, components: root.components }];
  document.nodes.push({ id: groupId, hidden: false, locked: false }); document.projectData.styles = `html{position:${html}}body{margin:18px;position:${body};height:2000px}`;
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] });
  await design.open(); const frame = page.frameLocator('.gjs-frame'); const node = frame.locator(`[data-dc-id="${ids[0]}"]`);
  await node.evaluate((element, y) => element.ownerDocument.defaultView!.scrollTo(0, y), scroll);
  const before = await node.evaluate(element => { const rect = element.getBoundingClientRect(); return { x: rect.x + window.scrollX, y: rect.y + window.scrollY }; });
  await page.locator(`[data-layer-id="${groupId}"]`).click(); await page.getByRole('button', { name: 'Ungroup', exact: true }).click(); await expect(page.getByRole('status')).toHaveText('saved');
  await expect.poll(() => node.evaluate(element => { const rect = element.getBoundingClientRect(); return { x: rect.x + window.scrollX, y: rect.y + window.scrollY }; })).toEqual(before);
});
test('copied descendants retain relative inherited line height, font size and currentColor', async ({ page, design }) => {
  const document = structuredClone(design.artboard); const root = rootOf(document); const parentId = crypto.randomUUID(); const grandchildId = crypto.randomUUID();
  const child = root.components[0] as Record<string, core.JsonValue>; child.attributes = { 'data-dc-id': ids[0]!, class: 'child' };
  child.components = [{ type: 'textnode', content: 'Layer 1' }, { tagName: 'span', attributes: { 'data-dc-id': grandchildId, class: 'grandchild' }, components: [{ type: 'textnode', content: 'Grandchild' }] }];
  root.components = [{ tagName: 'div', attributes: { 'data-dc-id': parentId, class: 'card' }, components: [child] }];
  document.nodes = [document.nodes[0]!, ...[parentId, grandchildId].map(id => ({ id, hidden: false, locked: false }))];
  document.projectData.styles = 'body{font-size:20px;line-height:1.5;color:blue;fill:currentColor}.child{font-size:2em;color:red}.grandchild{font-size:50%;color:green}';
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] });
  await design.open(); const source = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`);
  await expect(source).toHaveCSS('line-height', '60px'); await expect(source).toHaveCSS('fill', 'rgb(255, 0, 0)');
  await page.locator(`[data-layer-id="${parentId}"]`).click(); await page.getByRole('button', { name: 'Copy', exact: true }).click(); await page.getByRole('button', { name: /^Second/ }).click(); await page.getByRole('button', { name: 'Paste', exact: true }).click();
  const grandchild = page.frameLocator('.gjs-frame').locator('[data-dc-id]').last(); const copy = grandchild.locator('..'); await expect(copy).toHaveText('Layer 1Grandchild'); await expect(copy).not.toHaveAttribute('data-dc-id', ids[0]!);
  await expect(copy).toHaveCSS('font-size', '40px'); await expect(copy).toHaveCSS('line-height', '60px'); await expect(copy).toHaveCSS('fill', 'rgb(255, 0, 0)');
  await expect(grandchild).toHaveCSS('font-size', '20px'); await expect(grandchild).toHaveCSS('line-height', '30px'); await expect(grandchild).toHaveCSS('fill', 'rgb(0, 128, 0)');
  const copiedId = await copy.getAttribute('data-dc-id'); await page.locator(`[data-layer-id="${copiedId}"]`).click();
  await page.getByLabel('Font size', { exact: true }).fill('60px'); await page.getByLabel('Font size', { exact: true }).press('Tab');
  await expect(copy).toHaveCSS('line-height', '90px'); await expect(grandchild).toHaveCSS('font-size', '30px'); await expect(grandchild).toHaveCSS('line-height', '45px');
});
