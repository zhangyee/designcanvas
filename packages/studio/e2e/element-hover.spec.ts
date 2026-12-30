import { test, expect, zoomControl } from './fixture.js';

test('one tool owns element hover through fractional zoom and pan under a stationary pointer', async ({ page, design }) => {
  await design.open({ properties: false });
  const frame = page.locator('.gjs-frame');
  const layer = frame.contentFrame().getByText('Layer 1', { exact: true });
  const overlay = page.locator('.dc-element-hover');
  const native = page.locator('.gjs-highlighter:visible,.gjs-badge:visible');
  const aligned = async (mode: 'select' | 'comment') => {
    await expect(overlay).toHaveCount(1);
    await expect(overlay).toHaveClass(new RegExp(mode + '-hover'));
    await expect.poll(async () => {
      const target = await layer.boundingBox();
      const box = await overlay.boundingBox();
      if (!target || !box) return Infinity;
      return Math.max(...(['x', 'y', 'width', 'height'] as const).map(key => Math.abs(target[key] - box[key])));
    }).toBeLessThan(1);
    await expect(native).toHaveCount(0);
  };
  const tool = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await layer.hover();
  await aligned('select');
  const zoom = await zoomControl(page);
  await zoom.fill('55');
  await zoom.press('Enter');
  await page.keyboard.press('Escape');
  for (const mode of ['select', 'comment'] as const) {
    if (mode === 'comment') await tool('Comments');
    await layer.hover();
    await aligned(mode);
    const before = (await layer.boundingBox())!;
    await page.locator('.canvas-viewport').dispatchEvent('wheel', { deltaX: 12.5, deltaY: 4.5 });
    await expect.poll(async () => (await layer.boundingBox())!.x).toBeLessThan(before.x - 10);
    await aligned(mode);
    await page.locator('.canvas-viewport').dispatchEvent('wheel', {
      ctrlKey: true, deltaY: -15, clientX: before.x + before.width / 2, clientY: before.y + before.height / 2,
    });
    await expect.poll(async () => (await layer.boundingBox())!.width).toBeGreaterThan(before.width + 5);
    await aligned(mode);
    await page.mouse.move(5, 5);
    await expect(overlay).toHaveCount(0);
  }
  await tool('Hand');
  const box = (await layer.boundingBox())!;
  await page.mouse.move(box.x + 10, box.y + 8);
  await expect(overlay).toHaveCount(0);
  await expect(native).toHaveCount(0);
  await tool('Select');
  await layer.hover();
  await aligned('select');
});
