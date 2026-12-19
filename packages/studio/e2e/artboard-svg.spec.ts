import type { FrameLocator } from '@playwright/test';
import { core, expect, test } from './fixture.js';

const svgNamespace = 'http://www.w3.org/2000/svg';
const htmlNamespace = 'http://www.w3.org/1999/xhtml';
const icon = `<button aria-label="Open account">
  <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
    <defs><linearGradient id="ink"><stop offset="0" stop-color="#1559a0"/></linearGradient></defs>
    <desc><span>Account icon</span></desc>
    <g fill="none" stroke="url(#ink)">
      <path d="M2 20 L12 4 L22 20" stroke-width="2"/>
      <circle cx="12" cy="12" r="3" fill="#1559a0"/>
    </g>
  </svg>
</button>`;

async function expectInlineIcon(frame: FrameLocator) {
  const svg = frame.locator('svg[viewBox]');
  await expect(svg).toHaveAttribute('viewBox', '0 0 24 24');
  expect(await svg.evaluate(element => element.namespaceURI)).toBe(svgNamespace);
  expect(await svg.locator('defs > linearGradient > stop').evaluate(element => element.namespaceURI)).toBe(svgNamespace);
  expect(await svg.locator('desc > span').evaluate(element => element.namespaceURI)).toBe(htmlNamespace);
  const path = svg.locator('g > path');
  await expect(path).toHaveCSS('stroke-width', '2px');
  expect(await path.evaluate(element => ({ namespace: element.namespaceURI, width: (element as SVGGraphicsElement).getBBox().width }))).toEqual({ namespace: svgNamespace, width: 20 });
  await expect(svg.locator('g > circle')).toHaveCSS('fill', 'rgb(21, 89, 160)');
}

test('inline SVG icons render in the first editor and when switching between artboards', async ({ page, design }) => {
  const task = await core.readTask(design.project, design.taskId);
  const boards = task.variants[0]!.artboards;
  await core.applyTransaction(design.project, {
    schemaVersion: 1,
    taskId: design.taskId,
    baseTaskRevision: task.taskRevision,
    operations: boards.map(board => ({
      type: 'artboard.replace',
      artboard: core.importArtboardHtml({ id: board.id, name: board.name, semanticSlot: board.semanticSlot, width: 800, height: 600, html: icon }),
    })),
  });
  const saved = await core.readTask(design.project, design.taskId);
  await design.open({ properties: false, view: 'initial' });
  const [first, second] = boards.map(board => page.locator(`[data-dc-artboard="${board.id}"]`));
  await expectInlineIcon(first!.frameLocator('.gjs-frame'));
  await expectInlineIcon(second!.frameLocator('iframe[title="Preview: Second"]'));
  await page.getByRole('button', { name: 'Edit Second', exact: true }).click();
  await expectInlineIcon(first!.frameLocator('iframe[title="Preview: Page"]'));
  await expectInlineIcon(second!.frameLocator('.gjs-frame'));
  expect(await core.readTask(design.project, design.taskId)).toEqual(saved);
});

test('moves an inline SVG layer without writing invalid position coordinates', async ({ page, design }) => {
  const artboard = core.importArtboardHtml({ id: design.artboard.id, name: 'Page', semanticSlot: 'page', width: 800, height: 600, html: '<svg viewBox="0 0 24 24" width="24" height="24" style="position:absolute;left:115px;top:70px"><rect width="24" height="24" fill="#1559a0" style="pointer-events:none"/></svg>' });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard }] });
  await design.open();
  await page.locator(`[data-layer-id="${artboard.nodes[0]!.id}"]`).click();
  const svg = page.frameLocator('.gjs-frame').locator('svg[viewBox]');
  const box = (await svg.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 59, box.y + box.height / 2 + 37, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(3);
  await page.reload();
  await expect(svg).toHaveCSS('left', '174px');
  await expect(svg).toHaveCSS('top', '107px');
});

test('moves a transformed inline SVG without applying its translation twice', async ({ page, design }) => {
  const artboard = core.importArtboardHtml({ id: design.artboard.id, name: 'Page', semanticSlot: 'page', width: 800, height: 600, html: '<svg viewBox="0 0 24 24" width="24" height="24" style="display:block;margin:15px 20px;transform:translate(25px,10px)"><rect width="24" height="24" fill="#1559a0" style="pointer-events:none"/></svg>' });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard }] });
  await design.open();
  await page.locator(`[data-layer-id="${artboard.nodes[0]!.id}"]`).click();
  const svg = page.frameLocator('.gjs-frame').locator('svg[viewBox]');
  const position = () => svg.evaluate(element => {
    const { x, y } = element.getBoundingClientRect();
    return { x, y };
  });
  const before = await position();
  const box = (await svg.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 59, y + 37, { steps: 5 });
  await page.mouse.up();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(3);
  await page.reload();
  await expect.poll(position).toEqual({ x: before.x + 59, y: before.y + 37 });
  await expect(svg).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 25, 10)');
});

test('ungrouping preserves an inline SVG layer’s position and size', async ({ page, design }) => {
  const artboard = core.importArtboardHtml({ id: design.artboard.id, name: 'Page', semanticSlot: 'page', width: 800, height: 600, html: '<div data-dc-role="group" style="position:absolute;left:115px;top:70px"><svg viewBox="0 0 24 24" width="24" height="24" style="display:block;padding:3px;border:1px solid black"><rect width="24" height="24" fill="#1559a0"/></svg></div>' });
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard }] });
  await design.open();
  const svg = page.frameLocator('.gjs-frame').locator('svg[viewBox]');
  const measure = () => svg.evaluate(element => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  });
  const before = await measure();
  await page.locator(`[data-layer-id="${artboard.nodes[0]!.id}"]`).click();
  await page.getByRole('button', { name: 'Ungroup', exact: true }).click();
  await expect.poll(async () => (await core.readTask(design.project, design.taskId)).taskRevision).toBe(3);
  await expect.poll(measure).toEqual(before);
});
