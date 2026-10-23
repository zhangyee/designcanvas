import { taskAction, test, expect, ids, core } from './fixture.js';

test('Free drag uses rendered percentage coordinates as its pixel baseline', async ({ page, design }) => {
  const document = structuredClone(design.artboard);
  const root = (document.projectData.pages as { component: { style: Record<string, string>; components: { style: Record<string, string> }[] } }[])[0]!.component;
  root.style = { position: 'relative', width: '800px', height: '600px' };
  root.components[0]!.style = { position: 'absolute', left: '50%', top: '10%', width: '100px', height: '40px' };
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] });
  await design.open(); await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  const node = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`); const before = (await node.boundingBox())!;
  await page.mouse.move(before.x + 10, before.y + 10); await page.mouse.down(); await page.mouse.move(before.x + 50, before.y + 30, { steps: 5 }); await page.mouse.up();
  await expect(node).toHaveCSS('left', '440px'); await expect(node).toHaveCSS('top', '80px');
});

test('Grid drag follows unequal computed tracks, gaps and padding', async ({ page, design }) => {
  const document = structuredClone(design.artboard);
  const root = (document.projectData.pages as { component: { attributes: Record<string, string>; components: { style: Record<string, string> }[] } }[])[0]!.component;
  root.attributes = { class: 'grid' }; root.components[0]!.style = { width: '60px', height: '20px', 'grid-column': '1 / span 2', 'grid-row': '1' };
  document.projectData.styles = '.grid{display:grid;grid-template-columns:70px 100px 150px 200px;grid-template-rows:80px 150px;column-gap:20px;row-gap:40px;padding:20px;width:700px;height:400px}';
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] });
  await design.open(); await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  const node = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`); const before = (await node.boundingBox())!;
  await page.mouse.move(before.x + 10, before.y + 10); await page.mouse.down(); await page.mouse.move(before.x + 390, before.y + 130, { steps: 5 }); await page.mouse.up();
  await expect(node).toHaveCSS('grid-column-start', '4'); await expect(node).toHaveCSS('grid-row-start', '2'); await expect(node).toHaveCSS('grid-column-end', 'span 2');
});

test('duplicate artboard creates disjoint node identities', async ({ page, design }) => {
  await design.open(); await page.getByRole('button', { name: 'Duplicate artboard', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Page copy/ })).toBeVisible();
  const manifest = await core.readTask(design.project, design.taskId); const ref = manifest.variants[0]!.artboards.at(-1)!;
  const copy = JSON.parse(Buffer.from(await core.getObject(core.openTask(design.project, design.taskId), ref.object)).toString()) as core.ArtboardDocumentV1;
  expect(copy.nodes.some(node => design.artboard.nodes.some(old => old.id === node.id))).toBe(false);
});

test('artboard display number survives reorder, deletion and reload', async ({ page, design }) => {
  await design.open(); await page.getByRole('button', { name: /^Second/ }).click();
  await page.getByRole('button', { name: 'Move artboard earlier', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Second/ })).toHaveText('Second #2');
  await page.getByRole('button', { name: /^Page #/ }).click(); await page.getByRole('button', { name: 'Delete artboard', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('saved'); await page.reload();
  await (await taskAction(page, 'Properties')).click();
  await expect(page.getByRole('button', { name: /^Second/ })).toHaveText('Second #2');
});

test('duplicate and cross-artboard paste preserve ID CSS with state and media rules', async ({ page, design }) => {
  const document = structuredClone(design.artboard);
  const root = (document.projectData.pages as { component: { components: { attributes: Record<string, string> }[] } }[])[0]!.component;
  root.components[0]!.attributes.id = 'hero';
  document.projectData.styles = ':root{--hero-color:rgb(12,34,56)}#hero{color:var(--hero-color)}@media(min-width:300px){#hero{background-color:rgb(23,45,67)}}#hero:hover{color:rgb(78,90,12)}';
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] });
  await design.open(); await page.getByRole('button', { name: 'Layer 1', exact: true }).click(); await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  const copied = page.frameLocator('.gjs-frame').locator('[data-dc-id]').nth(1);
  await expect(copied).toHaveCSS('background-color', 'rgb(23, 45, 67)');
  await copied.hover(); await expect(copied).toHaveCSS('color', 'rgb(78, 90, 12)');
  await page.getByRole('button', { name: 'Copy', exact: true }).click();
  await page.getByRole('button', { name: /^Second/ }).click(); await page.getByRole('button', { name: 'Paste', exact: true }).click();
  const pasted = page.frameLocator('.gjs-frame').locator('[data-dc-id]').last();
  await expect(pasted).toHaveCSS('background-color', 'rgb(23, 45, 67)');
  await expect(pasted).toHaveCSS('color', 'rgb(12, 34, 56)');
  await pasted.hover(); await expect(pasted).toHaveCSS('color', 'rgb(78, 90, 12)');
  await page.reload();
  const projection = page.frameLocator('iframe[title="Preview: Second"]').locator('[data-dc-id]').last();
  await expect(projection).toHaveCSS('background-color', 'rgb(23, 45, 67)'); await expect(projection).toHaveCSS('color', 'rgb(12, 34, 56)');
  await (await taskAction(page, 'Properties')).click();
  await page.getByRole('button', { name: /^Second/ }).click();
  await expect(page.frameLocator('.gjs-frame').locator('[data-dc-id]').last()).toHaveCSS('background-color', 'rgb(23, 45, 67)');
});

for (const origin of ['stylesheet', 'flow']) test(`Free drag preserves the ${origin} pixel baseline`, async ({ page, design }) => {
  const document = structuredClone(design.artboard);
  if (origin === 'stylesheet') {
    const root = (document.projectData.pages as { component: { components: { attributes: Record<string, string>; style: Record<string, string> }[] } }[])[0]!.component;
    root.components[1]!.attributes.id = 'target'; delete root.components[1]!.style.left; delete root.components[1]!.style.top;
    document.projectData.styles = '#target{position:absolute;left:240px;top:80px}';
    await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] });
  }
  await design.open(); await page.getByRole('button', { name: 'Layer 2', exact: true }).click();
  const node = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[1]}"]`); const before = (await node.boundingBox())!;
  await page.mouse.move(before.x + 10, before.y + 10); await page.mouse.down(); await page.mouse.move(before.x + 50, before.y + 30, { steps: 5 }); await page.mouse.up();
  await expect(node).toHaveCSS('left', origin === 'stylesheet' ? '280px' : '40px'); await expect(node).toHaveCSS('top', origin === 'stylesheet' ? '100px' : '60px');
});

test('ungroup preserves member geometry after group translation and scale', async ({ page, design }) => {
  const document = structuredClone(design.artboard); const groupId = crypto.randomUUID();
  const root = (document.projectData.pages as { component: { components: core.JsonValue[] } }[])[0]!.component;
  root.components = [{ tagName: 'div', attributes: { 'data-dc-id': groupId }, style: { position: 'absolute', left: '120px', top: '80px', width: '250px', height: '150px', transform: 'scale(1.5)', 'transform-origin': '0 0' }, components: root.components }];
  document.nodes.push({ id: groupId, hidden: false, locked: false, semanticRole: 'group' });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] });
  await design.open(); const node = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`); const before = (await node.boundingBox())!;
  await page.locator(`[data-layer-id="${groupId}"]`).click(); await page.getByRole('button', { name: 'Ungroup', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('saved');
  await expect.poll(async () => Math.round((await node.boundingBox())!.x)).toBe(Math.round(before.x));
  const after = (await node.boundingBox())!; expect(after.y).toBeCloseTo(before.y, 0); expect(after.width).toBeCloseTo(before.width, 0); expect(after.height).toBeCloseTo(before.height, 0);
});

test('artboard dragging snaps edges and shows temporary guides without frame writes', async ({ page, design }) => {
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: { ...design.artboard, projectData: { ...design.artboard.projectData, dcCanvas: { x: 0, y: 0 } } } }] });
  await design.open(); const header = page.getByLabel('Move artboard Page', { exact: true }); const before = (await header.boundingBox())!;
  await page.mouse.move(before.x + 5, before.y + 10); await page.mouse.down(); await page.mouse.move(before.x + 50, before.y + 10, { steps: 5 });
  await expect(page.getByTestId('artboard-snap-guide').first()).toBeVisible();
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
  await page.mouse.up(); await expect(page.getByRole('status')).toHaveText('saved');
  await expect(header.locator('xpath=ancestor::article')).toHaveCSS('left', '48px'); await expect(page.getByTestId('artboard-snap-guide')).toHaveCount(0);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(3);
});
