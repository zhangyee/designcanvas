import { test, expect, core, viewAction } from './fixture.js';
import type { Page } from '@playwright/test';
async function saveComment(page: Page, body: string) { await page.getByRole('textbox', { name: 'Comment body', exact: true }).fill(body); await page.getByRole('button', { name: 'Save comment', exact: true }).click(); await expect(page.getByRole('dialog', { name: 'New comment' })).toHaveCount(0); }
async function view(page: Page) { return page.evaluate(async () => { const session = await (await fetch('/session')).json(); return (await (await fetch('/commands', { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': session.csrf }, body: JSON.stringify({ command: 'view get', input: { schemaVersion: 1, taskId: session.taskId } }) })).json()).data; }); }
test('production comments create node, blank and region anchors on active and passive frames at zoom/pan', async ({ page, design }) => {
  await page.addInitScript(() => { (window as unknown as { designCanvasAnnotations: unknown }).designCanvasAnnotations = { registerSurface() { throw new Error('Legacy host must not be detected'); } }; });
  await design.open({ properties: false, view: 'initial' }); await (await viewAction(page, 'Zoom out')).click(); await page.keyboard.press('Escape');
  await page.locator('.canvas-viewport').dispatchEvent('wheel', { deltaX: 20.5, deltaY: 10.5 });
  await page.getByRole('button', { name: 'Comments', exact: true }).click();
  const active = page.locator('.gjs-frame'); const passive = page.locator('iframe[title="Preview: Second"]');
  await active.contentFrame().getByText('Layer 1', { exact: true }).click(); await saveComment(page, 'Active node');
  await passive.contentFrame().getByText('Layer 1', { exact: true }).click(); await saveComment(page, 'Passive node');
  const rect = (await passive.boundingBox())!;
  await page.mouse.click(rect.x + rect.width * .65, rect.y + rect.height * .6); await saveComment(page, 'Board blank');
  await page.mouse.move(rect.x + rect.width * .5, rect.y + rect.height * .4); await page.mouse.down(); await page.mouse.move(rect.x + rect.width * .65, rect.y + rect.height * .5, { steps: 4 }); await page.mouse.up(); await saveComment(page, 'Region');
  await page.screenshot({ path: '.superpowers/sdd/2026-10-22-orca-host-v1/task-5-comments.png' });
  const comments = await core.readComments(design.project, design.taskId); expect(comments.comments).toHaveLength(4);
  expect(comments.comments[0]!.anchor.nodeId).toBe(design.artboard.nodes[0]!.id); expect(comments.comments[1]!.anchor.nodeId).toBe(design.artboard.nodes[0]!.id);
  expect(comments.comments[2]!.anchor.nodeId).toBeUndefined(); expect(comments.comments[3]!.anchor.region).toBeDefined();
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1); await expect(page.locator('.gjs-editor')).toHaveCount(1);
  await page.getByRole('button', { name: 'Resolve comment', exact: true }).first().click(); await expect.poll(async () => (await core.readComments(design.project, design.taskId)).comments[0]!.status).toBe('resolved');
  const live = await view(page); expect(live.activeArtboardId).toBe(design.artboard.id); expect(live.visibleArtboardIds).toHaveLength(2); expect(live.dirty).toBe(false);
});
test('external comment edits invalidate open drafts and canonical-only changes hide stale markers', async ({ page, design }) => {
  const made = await core.createComment(design.project, design.taskId, { baseRevision: 0, anchor: { artboardId: design.artboard.id, nodeId: design.artboard.nodes[0]!.id, baseTaskRevision: 1, baseArtboardRevision: 1 }, body: 'Original comment' });
  await design.open({ properties: false }); await page.getByRole('button', { name: 'Comments', exact: true }).click();
  await page.getByRole('button', { name: 'Edit comment', exact: true }).click(); await page.getByRole('textbox', { name: 'Edit comment body' }).fill('Local unsaved draft');
  await core.updateComment(design.project, design.taskId, { baseRevision: 1, commentId: made.comment.id, body: 'External body' });
  await expect(page.getByRole('alert')).toContainText('Comments changed'); await expect(page.getByRole('button', { name: 'Save edited comment' })).toBeDisabled();
  expect((await core.readComments(design.project, design.taskId)).comments[0]!.body).toBe('External body');
  await page.getByRole('button', { name: 'Cancel edit' }).click(); await expect(page.locator('.comment-marker')).toHaveCount(1);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'task.rename', name: 'External rename' }] });
  await expect(page.getByText('Stale anchor', { exact: true })).toBeVisible(); await expect(page.locator('.comment-marker')).toHaveCount(0);
  await core.updateComment(design.project, design.taskId, { baseRevision: 2, commentId: made.comment.id, status: 'resolved', resolvedBy: 'agent' }); await expect(page.getByText('Resolved', { exact: true })).toBeVisible();
});
test('view includes local text draft dirty and actual viewport visibility', async ({ page, design }) => {
  const firstView = page.waitForResponse(response => response.url().endsWith('/commands') && response.request().postDataJSON()?.command === 'view set');
  await design.open({ properties: false }); await firstView;
  const node = page.locator('.gjs-frame').contentFrame().getByText('Layer 1', { exact: true }); await node.dblclick(); await node.press('End'); await node.press('x');
  await expect.poll(async () => (await view(page))?.dirty).toBe(true);
  await page.getByRole('button', { name: 'Comments', exact: true }).click();
  await expect.poll(async () => (await view(page))?.dirty).toBe(false);
  await page.locator('.canvas-viewport').dispatchEvent('wheel', { deltaX: 3000.5, deltaY: 3000.5 });
  await expect.poll(async () => (await view(page))?.visibleArtboardIds).toEqual([]);
});
test('hover identifies authored pixels and active region, outer blank and modal gestures do not edit', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' }); await page.getByRole('button', { name: 'Comments', exact: true }).click();
  const frame = page.locator('.gjs-frame'); await frame.contentFrame().getByText('Layer 1', { exact: true }).hover(); await expect(page.locator('.comment-hover')).toBeVisible();
  const bounds = (await frame.boundingBox())!;
  await page.mouse.move(bounds.x + bounds.width * .4, bounds.y + bounds.height * .4); await page.mouse.down(); await page.mouse.move(bounds.x + bounds.width * .55, bounds.y + bounds.height * .5, { steps: 3 }); await page.mouse.up(); await saveComment(page, 'Active region');
  const anchor = (await core.readComments(design.project, design.taskId)).comments[0]!.anchor;
  expect(anchor.region!.x).toBeCloseTo(320, -1); expect(anchor.region!.width).toBeCloseTo(120, -1);
  await page.mouse.click(400, 150); await expect(page.getByRole('dialog', { name: 'New comment' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Focus Page', exact: true }).click(); const focus = page.getByRole('dialog', { name: 'Artboard focus preview' }); await focus.locator('iframe').contentFrame().getByText('Layer 1', { exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'New comment' })).toHaveCount(0); expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});
test('unchanged board captures latest task revision and stale passive pixels cannot create comments', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' }); await page.getByRole('button', { name: 'Comments', exact: true }).click();
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'task.rename', name: 'Latest task' }] });
  await expect(page.locator('.dc-title')).toContainText('Latest task');
  await page.locator('.gjs-frame').contentFrame().getByText('Layer 1', { exact: true }).click(); await saveComment(page, 'Fresh on unchanged board');
  expect((await core.readComments(design.project, design.taskId)).comments[0]!.anchor).toMatchObject({ baseTaskRevision: 2, baseArtboardRevision: 1 });
  const manifest = await core.readTask(design.project, design.taskId); const second = manifest.variants[0]!.artboards[1]!;
  let release!: () => void; let requested!: () => void; const gate = new Promise<void>(resolve => { release = resolve; }); const loading = new Promise<void>(resolve => { requested = resolve; });
  await page.route(`**/artboards/${second.id}/projection?revision=3`, async route => { requested(); await gate; await route.continue(); });
  try {
    const updated = core.ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await core.getObject(core.openTask(design.project, design.taskId), second.object)).toString()));
    (updated.projectData.pages as { component: { components: { components: { content: string }[] }[] } }[])[0]!.component.components[0]!.components[0]!.content = 'Fresh passive';
    await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 2, operations: [{ type: 'artboard.replace', artboard: updated }] }); await loading;
    const passive = page.locator('iframe[title="Preview: Second"]'); await expect(passive.contentFrame().getByText('Layer 1', { exact: true })).toBeVisible();
    await passive.contentFrame().getByText('Layer 1', { exact: true }).click(); await expect(page.getByRole('dialog', { name: 'New comment' })).toHaveCount(0);
    release(); await passive.contentFrame().getByText('Fresh passive', { exact: true }).click(); await saveComment(page, 'Fresh passive comment');
    expect((await core.readComments(design.project, design.taskId)).comments[1]!.anchor).toMatchObject({ artboardId: second.id, baseTaskRevision: 3, baseArtboardRevision: 2 });
  } finally { release(); }
});
test('body edits survive tray close, copy is local, and delete preserves canonical revision', async ({ page, design, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await design.open({ properties: false, view: 'initial' }); await page.getByRole('button', { name: 'Comments', exact: true }).click();
  await page.locator('.gjs-frame').contentFrame().getByText('Layer 1', { exact: true }).click(); await saveComment(page, 'Original');
  await page.getByRole('button', { name: 'Edit comment', exact: true }).click(); await page.getByRole('textbox', { name: 'Edit comment body' }).fill('Edited local comment');
  await page.getByRole('button', { name: 'Done commenting', exact: true }).click(); await page.getByRole('button', { name: 'Comments', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Edit comment body' })).toHaveValue('Edited local comment'); await page.getByRole('button', { name: 'Save edited comment' }).click();
  await expect(page.locator('.comment-body')).toHaveText('Edited local comment');
  await page.getByRole('button', { name: 'Copy comment prompt' }).click(); expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(`Design task ${design.taskId}`);
  await page.getByRole('button', { name: 'Delete comment', exact: true }).click(); await expect.poll(async () => (await core.readComments(design.project, design.taskId)).comments).toEqual([]);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});
test('comment mode takes gesture ownership from Hand and preserves an unfinished composer', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' }); await page.getByRole('button', { name: 'Hand', exact: true }).click(); await page.getByRole('button', { name: 'Comments', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Hand', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await page.locator('.gjs-frame').contentFrame().getByText('Layer 1', { exact: true }).click(); await page.getByRole('textbox', { name: 'Comment body', exact: true }).fill('Unfinished');
  await page.getByRole('button', { name: 'Hand', exact: true }).click(); await expect(page.getByRole('textbox', { name: 'Comment body', exact: true })).toHaveValue('Unfinished');
  await page.getByRole('button', { name: 'Cancel comment', exact: true }).click(); await page.getByRole('button', { name: 'Hand', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Comments', exact: true })).toHaveAttribute('aria-pressed', 'false'); expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});
