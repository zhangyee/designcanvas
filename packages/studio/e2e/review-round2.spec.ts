import { test, expect, ids, core } from './fixture.js';
test('copy preserves class and ID attribute selector combinations', async ({ page, design }) => {
  const document = structuredClone(design.artboard);
  const root = (document.projectData.pages as { component: { components: { attributes: Record<string, string> }[] } }[])[0]!.component;
  root.components[0]!.attributes = { 'data-dc-id': ids[0]!, id: 'hero', class: 'card featured' };
  document.projectData.styles = '[class~="card"]{color:rgb(12,34,56)}[class="card featured"]{padding:7px}[class^="ca"][id$="ro"]{border:3px solid red}@media(min-width:300px){[class*="ard"][id^="he"]{background:rgb(23,45,67)}}[class~="CARD" i]:hover{color:rgb(78,90,12)}';
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] });
  await design.open(); await page.getByRole('button', { name: 'Layer 1', exact: true }).click(); await page.getByRole('button', { name: 'Duplicate', exact: true }).click();
  const copied = page.frameLocator('.gjs-frame').locator('[data-dc-id]').nth(1);
  await expect(copied).toHaveCSS('color', 'rgb(12, 34, 56)'); await expect(copied).toHaveCSS('padding-left', '7px'); await expect(copied).toHaveCSS('border-left-width', '3px'); await expect(copied).toHaveCSS('background-color', 'rgb(23, 45, 67)');
  await copied.hover(); await expect(copied).toHaveCSS('color', 'rgb(78, 90, 12)');
  await page.getByRole('button', { name: 'Duplicate artboard', exact: true }).click(); await page.getByRole('button', { name: /^Page copy/ }).click();
  const clone = page.frameLocator('.gjs-frame').locator('[data-dc-id]').first(); await expect(clone).toHaveCSS('padding-left', '7px'); await expect(clone).toHaveCSS('background-color', 'rgb(23, 45, 67)');
});
test('copy inherits root typography and variables without document layout or paint', async ({ page, design }) => {
  const document = structuredClone(design.artboard);
  document.projectData.styles = 'body{margin:18px;padding:25px;background:rgb(200,100,50);font-size:19px;--ink:rgb(12,34,56)}[data-dc-id="'+ids[0]+'"]{color:var(--ink)}';
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] });
  await design.open(); await page.getByRole('button', { name: 'Layer 1', exact: true }).click(); await page.getByRole('button', { name: 'Copy', exact: true }).click(); await page.getByRole('button', { name: /^Second/ }).click(); await page.getByRole('button', { name: 'Paste', exact: true }).click();
  const pasted = page.frameLocator('.gjs-frame').locator('[data-dc-id]').last();
  await expect(pasted).toHaveCSS('color', 'rgb(12, 34, 56)'); await expect(pasted).toHaveCSS('font-size', '19px'); await expect(pasted).toHaveCSS('margin-left', '0px'); await expect(pasted).toHaveCSS('padding-left', '0px'); await expect(pasted).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});
test('ungroup preserves an unselected CSS-positioned parent and member pixels', async ({ page, design }) => {
  const document = structuredClone(design.artboard); const parentId = crypto.randomUUID(); const groupId = crypto.randomUUID();
  const root = (document.projectData.pages as { component: { components: core.JsonValue[] } }[])[0]!.component;
  root.components = [{ tagName: 'div', attributes: { 'data-dc-id': parentId, class: 'parent' }, components: [{ tagName: 'div', attributes: { 'data-dc-id': groupId }, style: { position: 'relative', left: '20px', top: '30px' }, components: root.components }] }];
  document.nodes.push(...[parentId, groupId].map(id => ({ id, hidden: false, locked: false })));
  document.projectData.styles = '.parent{position:absolute;left:100px;top:100px;width:300px;height:300px}';
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: document }] });
  await design.open(); const node = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`); const parent = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${parentId}"]`); const before = (await node.boundingBox())!; const parentBefore = (await parent.boundingBox())!;
  await page.locator(`[data-layer-id="${groupId}"]`).click(); await page.getByRole('button', { name: 'Ungroup', exact: true }).click(); await expect(page.getByRole('status')).toHaveText('saved');
  await expect(parent).toHaveCSS('position', 'absolute'); expect(await parent.boundingBox()).toEqual(parentBefore); expect(await node.boundingBox()).toEqual(before);
});
test('drag starts while a layer-panel target change is still queued', async ({ page, design }) => {
  await design.open(); await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  await expect(page.frameLocator('.gjs-frame').locator('.moveable-control-box')).toBeVisible();
  // Control the real Croact scheduling boundary, not Moveable behavior. The
  // target setter updates Studio selection before its deferred native listeners.
  await page.evaluate(() => {
    const original = window.setTimeout.bind(window); const clear = window.clearTimeout.bind(window); const queued = new Map<number, () => void>(); let sequence = 100000;
    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      if (typeof handler === 'function' && handler.toString().includes('$_setState')) { const id = sequence++; queued.set(id, () => handler(...args)); return id; }
      return original(handler, timeout, ...args);
    }) as typeof window.setTimeout;
    window.clearTimeout = (id: Parameters<typeof window.clearTimeout>[0]) => { if (typeof id === 'number') queued.delete(id); clear(id); };
    Object.assign(window, { releaseTargetUpdates: () => { window.setTimeout = original; window.clearTimeout = clear; for (const run of queued.values()) run(); queued.clear(); }, queuedTargetUpdates: () => queued.size });
  });
  await page.getByRole('button', { name: 'Layer 2', exact: true }).click();
  expect(await page.evaluate(() => (window as unknown as { queuedTargetUpdates: () => number }).queuedTargetUpdates())).toBeGreaterThan(0);
  const node = page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[1]}"]`); const box = (await node.boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + 10); await page.mouse.down(); await page.mouse.move(box.x + 50, box.y + 30, { steps: 5 }); await page.mouse.up();
  await page.evaluate(() => (window as unknown as { releaseTargetUpdates: () => void }).releaseTargetUpdates());
  await expect(node).toHaveCSS('left', '40px'); await expect(node).toHaveCSS('top', '60px');
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(2);
});
