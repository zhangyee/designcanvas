import { test, expect, ids, core } from './fixture.js';
for (const destination of ['duplicate', 'container', 'artboard']) test(`copy keeps external ancestor and sibling CSS in ${destination}`, async ({ page, design }) => {
  const document = structuredClone(design.artboard); const parentId = crypto.randomUUID(); const otherId = crypto.randomUUID(); const leadId = crypto.randomUUID();
  const root = (document.projectData.pages as { component: { components: core.JsonValue[] } }[])[0]!.component;
  const child = root.components[0] as Record<string, core.JsonValue>; child.attributes = { 'data-dc-id': ids[0]!, class: 'card' };
  root.components = [{ tagName: 'div', attributes: { 'data-dc-id': parentId, class: 'parent' }, components: [{ tagName: 'div', attributes: { 'data-dc-id': leadId, class: 'lead' } }, child] }, { tagName: 'div', attributes: { 'data-dc-id': otherId }, style: { width: '300px', height: '300px' }, components: [] }];
  document.nodes = [document.nodes[0]!, ...[parentId, otherId, leadId].map(id => ({ id, hidden: false, locked: false }))];
  document.projectData.styles = '[class="parent"] > .card{color:rgb(12,34,56)}[class~="parent"] .lead ~ [class~="card"]{background:rgb(23,45,67)}.parent:hover .card{outline:4px solid red}@media(min-width:300px){.parent > .card:hover{color:rgb(78,90,12)}}';
  document.projectData.styles += ':is(.parent > .card){padding-left:7px}.parent > .card:not(:hover){border-top:3px solid green}';
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] });
  await design.open(); const source = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`); await expect(source).toHaveCSS('color', 'rgb(12, 34, 56)');
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  if (destination === 'duplicate') await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  else {
    await page.getByRole('button', { name: 'Copy', exact: true }).click();
    if (destination === 'artboard') await page.getByRole('button', { name: /^Second/ }).click();
    else { await page.locator(`[data-layer-id="${otherId}"]`).click(); await page.getByRole('button', { name: 'Enter container', exact: true }).click(); }
    await page.getByRole('button', { name: 'Paste', exact: true }).click();
  }
  const copied = destination === 'duplicate' ? page.frameLocator('.gjs-frame').locator(`[data-dc-id="${parentId}"] > [data-dc-id]`).last() : destination === 'container' ? page.frameLocator('.gjs-frame').locator(`[data-dc-id="${otherId}"] > [data-dc-id]`).last() : page.frameLocator('.gjs-frame').locator('[data-dc-id]').last();
  await expect(copied).not.toHaveAttribute('data-dc-id', ids[0]!); await expect(page.getByRole('status')).toHaveText('saved');
  await expect(copied).toHaveText('Layer 1'); await expect(copied).toHaveCSS('color', 'rgb(12, 34, 56)'); await expect(copied).toHaveCSS('background-color', 'rgb(23, 45, 67)');
  await expect(copied).toHaveCSS('padding-left', '7px'); await expect(copied).toHaveCSS('border-top-width', '3px');
  await copied.hover(); await expect(copied).toHaveCSS('color', 'rgb(78, 90, 12)');
  await expect(copied).toHaveCSS('border-top-width', '0px');
  // Grapes adds its own 1px hover highlight; the absent source ancestor must
  // not contribute its authored 4px outline to the pasted subject.
  if (destination !== 'duplicate') await expect(copied).not.toHaveCSS('outline-width', '4px');
});
test('ungroup under a static body with margin uses the initial containing block', async ({ page, design }) => {
  const document = structuredClone(design.artboard); const groupId = crypto.randomUUID();
  const root = (document.projectData.pages as { component: { components: core.JsonValue[] } }[])[0]!.component;
  root.components = [{ tagName: 'div', attributes: { 'data-dc-id': groupId }, style: { position: 'relative', left: '20px', top: '30px' }, components: root.components }];
  document.nodes.push({ id: groupId, hidden: false, locked: false }); document.projectData.styles = 'body{margin:18px;position:static}';
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] });
  await design.open(); const node = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`); const before = (await node.boundingBox())!;
  await page.locator(`[data-layer-id="${groupId}"]`).click(); await page.getByRole('button', { name: 'Ungroup', exact: true }).click(); await expect(page.getByRole('status')).toHaveText('saved');
  await expect.poll(async () => Math.round((await node.boundingBox())!.x)).toBe(Math.round(before.x)); expect((await node.boundingBox())!.y).toBeCloseTo(before.y, 0);
});
test('copied inherited defaults preserve the source root cascade', async ({ page, design }) => {
  const document = structuredClone(design.artboard); document.projectData.styles = 'body{color:blue}:root{color:red}';
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] });
  await design.open(); await expect(page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`)).toHaveCSS('color', 'rgb(0, 0, 255)');
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click(); await page.getByRole('button', { name: 'Copy', exact: true }).click(); await page.getByRole('button', { name: /^Second/ }).click(); await page.getByRole('button', { name: 'Paste', exact: true }).click();
  await expect(page.frameLocator('.gjs-frame').locator('[data-dc-id]').last()).toHaveCSS('color', 'rgb(0, 0, 255)');
});
