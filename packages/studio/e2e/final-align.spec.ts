import { test, expect, core } from './fixture.js';
test.setTimeout(15000);
for (const layout of ['Free', 'Row inline', 'Row class', 'Column class', 'Grid class'] as const) test(`alignment uses rendered ${layout} geometry and axes`, async ({ page, design }) => {
  const inline = layout === 'Row inline' ? 'display:flex;flex-direction:row' : '';
  const css = layout === 'Free' ? '.parent{position:relative;width:800px;height:400px}.a{position:absolute;left:50%;top:20%;width:10%;height:20px}.b{position:absolute;left:20%;top:40%;width:20%;height:20px}' : `.parent{width:600px;height:200px;${layout === 'Row class' ? 'display:flex;flex-direction:row' : layout === 'Column class' ? 'display:flex;flex-direction:column' : layout === 'Grid class' ? 'display:grid;grid-template-columns:100px 100px' : ''}}.a,.b{width:100px;height:30px}`;
  const board = core.importArtboardHtml({ html: `<style>${css}</style><section class="parent" style="${inline}"><div class="a">First</div><div class="b">Other</div></section>`, id: design.artboard.id, name: 'Align', semanticSlot: 'page', width: 800, height: 600 });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: board }] }); await design.open();
  const [parent, first, other] = board.nodes.map(node => node.id); const frame = page.frameLocator('.gjs-frame'); const a = frame.getByText('First', { exact: true }); const b = frame.getByText('Other', { exact: true });
  const before = await a.evaluate(element => ({ x: (element as HTMLElement).offsetLeft, y: (element as HTMLElement).offsetTop, width: (element as HTMLElement).offsetWidth }));
  for (let index = 0; index < 3; index++) await page.getByRole('button', { name: 'Zoom out', exact: true }).click();
  await page.locator(`[data-layer-id="${first}"]`).click(); await page.locator(`[data-layer-id="${other}"]`).click({ modifiers: ['Shift'] });
  await page.getByLabel('Align / distribute').selectOption(layout === 'Column class' ? 'bottom' : 'right');
  await expect(page.getByRole('status')).toHaveText('saved');
  if (layout === 'Free') {
    await expect.poll(() => a.evaluate(element => (element as HTMLElement).offsetLeft)).toBe(400);
    expect(await b.evaluate(element => (element as HTMLElement).offsetLeft)).toBe(320);
    await page.getByRole('button', { name: 'Undo', exact: true }).click(); await expect.poll(() => b.evaluate(element => (element as HTMLElement).offsetLeft)).toBe(160);
  } else {
    const target = frame.locator(`[data-dc-id="${parent}"]`);
    await expect(target).toHaveCSS(layout === 'Grid class' ? 'justify-items' : 'justify-content', layout === 'Grid class' ? 'end' : 'flex-end');
    expect((await a.evaluate(element => ({ x: (element as HTMLElement).offsetLeft, y: (element as HTMLElement).offsetTop }))).x).toBe(layout === 'Column class' ? before.x : layout === 'Grid class' ? 0 : 400);
  }
});
