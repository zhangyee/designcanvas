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
test('external comment edits invalidate open drafts and a rename preserves markers', async ({ page, design }) => {
  const made = await core.createComment(design.project, design.taskId, { baseRevision: 0, anchor: { artboardId: design.artboard.id, nodeId: design.artboard.nodes[0]!.id, baseTaskRevision: 1, baseArtboardRevision: 1 }, body: 'Original comment' });
  await design.open({ properties: false }); await page.getByRole('button', { name: 'Comments', exact: true }).click();
  await page.getByRole('button', { name: 'Edit comment', exact: true }).click(); await page.getByRole('textbox', { name: 'Edit comment body' }).fill('Local unsaved draft');
  await core.updateComment(design.project, design.taskId, { baseRevision: 1, commentId: made.comment.id, body: 'External body' });
  await expect(page.getByRole('alert')).toContainText('Comments changed'); await expect(page.getByRole('button', { name: 'Save edited comment' })).toBeDisabled();
  expect((await core.readComments(design.project, design.taskId)).comments[0]!.body).toBe('External body');
  await page.getByRole('button', { name: 'Cancel edit' }).click(); await expect(page.locator('.comment-marker')).toHaveCount(1);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'task.rename', name: 'External rename' }] });
  await expect(page.locator('.dc-title')).toContainText('External rename');
  await expect(page.locator('.comment-marker')).toHaveCount(1);
  await expect(page.locator('.comment-stale')).toHaveCount(0);
  await core.updateComment(design.project, design.taskId, { baseRevision: 2, commentId: made.comment.id, status: 'resolved', resolvedBy: 'agent' }); await expect(page.getByRole('button', { name: 'Resolved (1)' })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('.comment-marker')).toHaveCount(0);
  await expect(page.getByText('External body')).toHaveCount(0);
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
  await page.getByRole('button', { name: 'Focus Page', exact: true }).click(); const focus = page.getByRole('dialog', { name: 'Prototype preview' }); await focus.locator('iframe').contentFrame().getByText('Layer 1', { exact: true }).click();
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
  await page.getByRole('button', { name: 'Close comments', exact: true }).click(); await page.getByRole('button', { name: 'Comments', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Edit comment body' })).toHaveValue('Edited local comment'); await page.getByRole('button', { name: 'Save edited comment' }).click();
  await expect(page.locator('.comment-body')).toHaveText('Edited local comment');
  await page.getByRole('button', { name: 'Copy for sending' }).click(); expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(`Design task ${design.taskId}`);
  await page.getByRole('button', { name: 'Delete comment', exact: true }).click(); await expect.poll(async () => (await core.readComments(design.project, design.taskId)).comments).toEqual([]);
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});
test('copies selected open comments together with their saved anchors and leaves them open', async ({ page, design, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const { project, taskId, artboard } = design;
  const anchor = { artboardId: artboard.id, nodeId: artboard.nodes[0]!.id, baseTaskRevision: 1, baseArtboardRevision: 1 };
  const first = await core.createComment(project, taskId, { baseRevision: 0, anchor, body: 'Review the old navigation' });
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'task.rename', name: 'Current design' }] });
  const current = { ...anchor, baseTaskRevision: 2 };
  const region = await core.createComment(project, taskId, {
    baseRevision: 1,
    anchor: { artboardId: artboard.id, region: { x: 14, y: 24, width: 40, height: 60 }, baseTaskRevision: 2, baseArtboardRevision: 1 },
    body: 'Review this area',
  });
  await core.createComment(project, taskId, { baseRevision: 2, anchor: current, body: 'Unselected comment' });
  const resolved = await core.createComment(project, taskId, { baseRevision: 3, anchor: current, body: 'Resolved comment' });
  await core.updateComment(project, taskId, { baseRevision: 4, commentId: resolved.comment.id, status: 'resolved', resolvedBy: 'user' });
  const saved = await core.readComments(project, taskId);
  await design.open({ properties: false });
  await page.getByRole('button', { name: 'Comments', exact: true }).click();
  const tray = page.getByRole('complementary', { name: 'Comments tray' });
  const copy = tray.getByRole('button', { name: 'Copy for sending', exact: true });
  await expect(copy).toBeEnabled();
  await expect(tray.getByRole('checkbox')).toHaveCount(3);
  await expect(tray.getByRole('checkbox', { checked: true })).toHaveCount(3);
  await expect(tray.locator('.comment-stale')).toHaveCount(0);
  await tray.getByRole('article').filter({ hasText: 'Unselected comment' }).getByRole('checkbox').uncheck();
  const selected = tray.locator(`[data-comment-id="${region.comment.id}"]`);
  await selected.getByRole('button', { name: 'Edit comment', exact: true }).click();
  await selected.getByRole('textbox', { name: 'Edit comment body' }).fill('Unsaved change');
  await expect(copy).toBeDisabled({ timeout: 2000 });
  await expect(tray.getByText('Save or cancel the selected edit before copying.')).toBeVisible();
  await selected.getByRole('button', { name: 'Cancel edit', exact: true }).click();
  await expect(copy).toBeEnabled();
  await tray.getByRole('article').filter({ hasText: 'Unselected comment' }).getByRole('button', { name: 'Edit comment', exact: true }).click();
  await expect(copy).toBeEnabled();
  await copy.click();
  await expect(tray.getByRole('status')).toContainText('Paste into your agent chat');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain(`Design task ${taskId}`);
  for (const value of [first.comment.id, region.comment.id, artboard.id, anchor.nodeId, 'Review the old navigation', 'Review this area', 'Address only the Studio comments listed below for this request', 'total still open', 'task revision 1', 'task revision 2', 'artboard revision 1', '"width":40']) expect(copied).toContain(value);
  expect(copied).not.toContain('Unselected comment');
  expect(copied).not.toContain('Resolved comment');
  expect(await core.readComments(project, taskId)).toEqual(saved);
  expect((await core.readTask(project, taskId)).taskRevision).toBe(2);
});
test('keeps the full selected prompt available when clipboard access is refused', async ({ page, design }) => {
  await page.addInitScript(() => {
    navigator.clipboard.writeText = async () => { throw new DOMException('Denied', 'NotAllowedError'); };
  });
  await page.setViewportSize({ width: 390, height: 400 });
  const { project, taskId, artboard } = design;
  const anchor = { artboardId: artboard.id, nodeId: artboard.nodes[0]!.id, baseTaskRevision: 1, baseArtboardRevision: 1 };
  const first = await core.createComment(project, taskId, { baseRevision: 0, anchor, body: 'First selected comment' });
  const second = await core.createComment(project, taskId, { baseRevision: 1, anchor, body: 'Second selected comment' });
  await design.open({ properties: false, view: 'initial' });
  await page.getByRole('button', { name: 'Comments', exact: true }).click();
  const tray = page.getByRole('complementary', { name: 'Comments tray' });
  await tray.getByRole('textbox', { name: 'Batch note' }).fill('Keep both headers');
  await tray.getByRole('button', { name: 'Copy for sending' }).press('Enter');
  await expect(tray.getByRole('alert')).toContainText('Clipboard access is unavailable');
  const prepared = tray.getByRole('textbox', { name: 'Prepared comment prompt' });
  await expect(prepared).toBeInViewport({ ratio: 1, timeout: 2000 });
  await page.keyboard.press('Tab');
  await expect(prepared).toBeFocused();
  await expect(prepared).toHaveAttribute('readonly', '');
  const prompt = await prepared.inputValue();
  for (const value of [taskId, artboard.id, anchor.nodeId, first.comment.id, second.comment.id, 'Keep both headers', 'First selected comment', 'Second selected comment']) expect(prompt).toContain(value);
  await expect(tray.getByRole('status')).toHaveCount(0);
  expect((await core.readComments(project, taskId)).revision).toBe(2);
});
test('comment mode takes gesture ownership from Hand and preserves an unfinished composer', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' }); await page.getByRole('button', { name: 'Hand', exact: true }).click(); await page.getByRole('button', { name: 'Comments', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Hand', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await page.locator('.gjs-frame').contentFrame().getByText('Layer 1', { exact: true }).click(); await page.getByRole('textbox', { name: 'Comment body', exact: true }).fill('Unfinished');
  await page.getByRole('button', { name: 'Hand', exact: true }).click(); await expect(page.getByRole('textbox', { name: 'Comment body', exact: true })).toHaveValue('Unfinished');
  await page.getByRole('button', { name: 'Cancel comment', exact: true }).click(); await page.getByRole('button', { name: 'Hand', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Comments', exact: true })).toHaveAttribute('aria-pressed', 'false'); expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});
test('real pin click reveals the existing tray item without creating an anchor', async ({ page, design }) => {
  for (let i = 0; i < 14; i++) await core.createComment(design.project, design.taskId, { baseRevision: i, anchor: { artboardId: design.artboard.id, baseTaskRevision: 1, baseArtboardRevision: 1, region: { x: i === 13 ? 250 : 20, y: i === 13 ? 150 : 20, width: 10, height: 10 } }, body: `Comment ${i + 1}: ${'Synthetic review text. '.repeat(8)}` });
  await design.open({ properties: false, view: 'initial' }); await page.getByRole('button', { name: 'Comments', exact: true }).click();
  const pin = page.getByRole('button', { name: 'Comment 14', exact: true }); await expect(pin).toBeVisible(); const bounds = (await pin.boundingBox())!;
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await expect.poll(() => page.locator('.comment-list').evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect(page.locator('.comment-item').last()).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('dialog', { name: 'New comment' })).toHaveCount(0); expect((await core.readComments(design.project, design.taskId)).revision).toBe(14); expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});
test('compact toolbar and nearby tray close preserve composer and edit drafts', async ({ page, design }) => {
  await design.open({ properties: false, view: 'initial' });
  const toggle = page.locator('.studio-title-capsule').getByRole('button', { name: 'Comments', exact: true }); await expect(toggle).toHaveCount(1); await toggle.click();
  const close = page.getByRole('complementary', { name: 'Comments tray' }).getByRole('button', { name: 'Close comments', exact: true });
  await page.locator('.gjs-frame').contentFrame().getByText('Layer 1', { exact: true }).click(); await page.getByRole('textbox', { name: 'Comment body', exact: true }).fill('Retain draft'); await close.click();
  await expect(page.getByRole('textbox', { name: 'Comment body', exact: true })).toHaveValue('Retain draft'); await saveComment(page, 'Saved comment');
  await page.getByRole('button', { name: 'Edit comment', exact: true }).click(); await page.getByRole('textbox', { name: 'Edit comment body' }).fill('Retain edit'); await close.click(); await expect(toggle).toHaveAttribute('aria-pressed', 'false'); await toggle.click(); await expect(page.getByRole('textbox', { name: 'Edit comment body' })).toHaveValue('Retain edit');
});
test('a transient failed view clear recovers automatically without another gesture', async ({ page, design }) => {
  const initial = page.waitForResponse(response => response.url().endsWith('/commands') && response.request().postDataJSON()?.command === 'view set'); await design.open({ properties: false }); await initial;
  const node = page.locator('.gjs-frame').contentFrame().getByText('Layer 1', { exact: true }); await node.click(); await expect.poll(async () => (await view(page))?.selectedNodeIds).toHaveLength(1);
  let failed = false; let attempts = 0;
  await page.route('**/commands', async route => { const packet = route.request().postDataJSON(); if (packet.command === 'view set' && packet.input.selectedNodeIds.length === 0) { attempts++; if (!failed) { failed = true; await route.fulfill({ status: 503, json: { error: { message: 'Synthetic temporary view outage' } } }); return; } } await route.continue(); });
  await page.mouse.click(500, 150); await expect.poll(() => failed).toBe(true);
  await expect.poll(async () => (await view(page))?.selectedNodeIds).toEqual([]); expect(attempts).toBe(2);
});

test('edits and copies one selection with a batch note in Comments without agent delivery', async ({ page, design, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const commands: string[] = [];
  page.on('request', request => {
    if (request.url().endsWith('/commands')) commands.push(request.postDataJSON().command);
  });
  const { project, taskId, artboard } = design;
  const anchor = { artboardId: artboard.id, baseTaskRevision: 1, baseArtboardRevision: 1 };
  await core.createComment(project, taskId, { baseRevision: 0, anchor, body: 'First comment' });
  await design.open({ properties: false, view: 'initial' });
  const toggle = page.getByRole('button', { name: 'Comments', exact: true });
  await toggle.click();
  const tray = page.getByRole('complementary', { name: 'Comments tray' });
  await expect(page.getByRole('button', { name: /Pending edits|Review edits|Send .* to Codex|Queue .* in Codex|Copy comment prompt/ })).toHaveCount(0);
  const copy = tray.getByRole('button', { name: 'Copy for sending' });
  await tray.getByRole('button', { name: 'Clear selection' }).click();
  await expect(copy).toBeDisabled();
  await page.locator('.gjs-frame').contentFrame().getByText('Layer 1', { exact: true }).click();
  await saveComment(page, 'Second comment');
  await expect(tray.getByRole('checkbox', { checked: true })).toHaveCount(1);
  const second = tray.getByRole('article').last();
  await second.getByRole('button', { name: 'Edit comment' }).click();
  await second.getByRole('textbox').fill('Adjust heading');
  await second.getByRole('button', { name: 'Save edited comment' }).click();
  await expect(second).toContainText('Adjust heading');
  const note = tray.getByRole('textbox', { name: 'Batch note' });
  await note.fill('Keep layout\nKeep colors');
  await tray.getByRole('button', { name: 'Close comments' }).click();
  await toggle.click();
  await expect(note).toHaveValue('Keep layout\nKeep colors');
  const before = await core.readComments(project, taskId);
  await copy.click();
  await expect(tray.getByRole('status')).toContainText('Copied 1 comment');
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toContain('Adjust heading');
  expect(prompt).toContain('Keep layout\n> Keep colors');
  expect(prompt).not.toContain('First comment');
  expect(await core.readComments(project, taskId)).toEqual(before);
  await second.getByRole('button', { name: 'Resolve comment' }).click();
  const history = tray.getByRole('button', { name: 'Resolved (1)' });
  await expect(history).toHaveAttribute('aria-expanded', 'false');
  await expect(tray.getByText('Adjust heading')).toHaveCount(0);
  await history.click();
  await expect(second).toContainText('Resolved');
  await expect(second.getByRole('checkbox')).toHaveCount(0);
  await expect(copy).toBeDisabled();
  await expect(tray.getByRole('status')).toHaveCount(0);
  expect(commands.filter(command => command.startsWith('feedback '))).toEqual([]);
});

test('comment mode pans across preview and active frames exactly once and zooms at the pointer', async ({ page, design }) => {
  await design.open({ properties: false });
  const passive = page.locator('iframe[title="Preview: Second"]');
  const active = page.locator('.gjs-frame');
  const toggle = page.getByRole('button', { name: 'Comments', exact: true });
  await toggle.click();
  await toggle.click();
  await toggle.click();
  for (const frame of [passive, active]) {
    await expect(frame.contentFrame().getByText('Layer 1', { exact: true })).toBeVisible();
    const box = (await frame.boundingBox())!;
    await page.mouse.move(box.x + 100, box.y + 150);
    await page.mouse.wheel(0, 18);
    await expect.poll(async () => (await frame.boundingBox())!.y, { timeout: 1500 }).toBeCloseTo(box.y - 18, 0);
  }
  const before = (await passive.boundingBox())!;
  await passive.evaluate(element => {
    const body = (element as HTMLIFrameElement).contentDocument!.body;
    body.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -10, clientX: 100, clientY: 150 }));
  });
  await expect(page.getByRole('button', { name: 'Zoom: 111%' })).toBeVisible();
  const after = (await passive.boundingBox())!;
  expect(after.x + 100 * Math.exp(.1)).toBeCloseTo(before.x + 100, 0);
  expect(after.y + 150 * Math.exp(.1)).toBeCloseTo(before.y + 150, 0);
  expect((await core.readComments(design.project, design.taskId)).comments).toHaveLength(0);
});

test('pins follow each pan frame and keep their screen size while zooming', async ({ page, design }) => {
  await core.createComment(design.project, design.taskId, { baseRevision: 0, anchor: {
    artboardId: design.artboard.id, baseTaskRevision: 1, baseArtboardRevision: 1,
    region: { x: 200, y: 150, width: 50, height: 40 },
  }, body: 'Track this region' });
  await design.open({ properties: false });
  await page.getByRole('button', { name: 'Comments', exact: true }).click();
  const pin = page.getByRole('button', { name: 'Comment 1', exact: true });
  await expect(pin).toBeVisible();
  const drift = await pin.evaluate(async marker => {
    const viewport = document.querySelector('.canvas-viewport')!;
    const frame = document.querySelector('.gjs-frame')!;
    const offset = () => marker.getBoundingClientRect().top - frame.getBoundingClientRect().top;
    const start = offset();
    const errors = [];
    for (let i = 0; i < 12; i++) {
      viewport.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 7 }));
      await new Promise(requestAnimationFrame);
      errors.push(Math.abs(offset() - start));
    }
    return Math.max(...errors);
  });
  expect(drift).toBeLessThan(1);
  const before = (await pin.boundingBox())!;
  await page.locator('.canvas-viewport').dispatchEvent('wheel', { ctrlKey: true, deltaY: -20, clientX: 260, clientY: 250 });
  await expect(page.getByRole('button', { name: 'Zoom: 122%' })).toBeVisible();
  const after = (await pin.boundingBox())!;
  expect(after.width).toBeCloseTo(before.width, 1);
  expect(after.y).toBeCloseTo(before.y, 0);
});

test('preview node pins and gestures reattach when scrolling an artboard back into view', async ({ page, design }) => {
  const task = await core.readTask(design.project, design.taskId);
  const second = task.variants[0]!.artboards[1]!;
  await core.createComment(design.project, design.taskId, { baseRevision: 0, anchor: {
    artboardId: second.id, nodeId: design.artboard.nodes[0]!.id, baseTaskRevision: 1, baseArtboardRevision: 1,
  }, body: 'Check this layer' });
  await design.open({ properties: false });
  await page.getByRole('button', { name: 'Comments', exact: true }).click();
  const pin = page.getByRole('button', { name: 'Comment 1', exact: true });
  const viewport = page.locator('.canvas-viewport');
  const preview = page.locator('iframe[title="Preview: Second"]');
  await expect(pin).toBeVisible();
  await viewport.dispatchEvent('wheel', { deltaY: 2000 });
  await expect(preview).toHaveCount(0);
  await expect(pin).toHaveCount(0);
  await viewport.dispatchEvent('wheel', { deltaY: -2000 });
  await expect(pin).toBeVisible();
  const before = (await pin.boundingBox())!;
  const frame = (await preview.boundingBox())!;
  await page.mouse.move(frame.x + 110, frame.y + 120);
  await page.mouse.wheel(0, 65);
  await expect.poll(async () => (await pin.boundingBox())?.y).toBeCloseTo(before.y - 65, 0);
  await preview.evaluate(element => {
    const body = (element as HTMLIFrameElement).contentDocument!.body;
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
      const event = new Event(type, { bubbles: true, cancelable: true });
      Object.assign(event, { clientX: 110, clientY: 120, scale: type === 'gesturestart' ? 1 : 1.2 });
      body.dispatchEvent(event);
      if (type === 'gesturechange') body.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -10 }));
    }
  });
  await expect(page.getByRole('button', { name: 'Zoom: 120%' })).toBeVisible();
  expect((await core.readTask(design.project, design.taskId)).taskRevision).toBe(1);
});

test('an edited element keeps its pin, its sibling stays current and a removed target stays in the tray', async ({ page, design }) => {
  const { project, taskId, artboard } = design;
  for (const [index, node] of artboard.nodes.slice(0, 2).entries()) {
    await core.createComment(project, taskId, { baseRevision: index, body: 'Review ' + index,
      anchor: { nodeId: node.id, artboardId: artboard.id, baseTaskRevision: 1, baseArtboardRevision: 1 } });
  }
  const updated = structuredClone(artboard);
  const children = (updated.projectData.pages as { component: { components: { components: { content: string }[] }[] } }[])[0]!.component.components;
  children[0]!.components[0]!.content = 'Revised text';
  const replace = (baseTaskRevision: number) => core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision, operations: [{ type: 'artboard.replace', artboard: updated }] });
  await replace(1);
  await design.open({ properties: false, view: 'initial' });
  await page.getByRole('button', { name: 'Comments', exact: true }).click();
  await expect(page.locator('.comment-stale')).toHaveText(['Target changed']);
  await expect(page.locator('.comment-marker')).toHaveCount(2);
  children.splice(0, 1);
  updated.nodes.splice(0, 1);
  await replace(2);
  await expect(page.locator('.comment-stale')).toHaveText(['Target missing']);
  await expect(page.locator('.comment-marker')).toHaveCount(1);
  await expect(page.getByText('1 of 2 selected')).toBeVisible();
  await expect(page.getByText('2 open')).toBeVisible();
});

test('four resolved comments stay out of new feedback and reopening checks the latest target', async ({ page, design, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const { project, taskId, artboard } = design;
  const anchor = { artboardId: artboard.id, nodeId: artboard.nodes[0]!.id, baseTaskRevision: 1, baseArtboardRevision: 1 };
  for (let i = 0; i < 4; i++) await core.createComment(project, taskId, { baseRevision: i, anchor, body: 'Old feedback ' + i });
  await core.resolveComments(project, taskId, { baseRevision: 4, all: true });
  await design.open({ properties: false, view: 'initial' });
  const toggle = page.getByRole('button', { name: 'Comments', exact: true });
  await toggle.click();
  const tray = page.getByRole('complementary', { name: 'Comments tray' });
  const history = tray.getByRole('button', { name: 'Resolved (4)' });
  await expect(history).toHaveAttribute('aria-expanded', 'false');
  await expect(tray.getByRole('article')).toHaveCount(0);
  await expect(tray.getByRole('button', { name: 'Copy for sending' })).toHaveCount(0);
  await history.click();
  await expect(tray.getByRole('article')).toHaveCount(4);
  await tray.getByRole('button', { name: 'Close comments' }).click();
  await toggle.click();
  await expect(history).toHaveAttribute('aria-expanded', 'false');
  await history.click();
  await page.locator('.gjs-frame').contentFrame().getByText('Layer 2', { exact: true }).click();
  await saveComment(page, 'New feedback');
  await expect(history).toHaveAttribute('aria-expanded', 'false');
  await expect(tray.getByRole('article')).toHaveCount(1);
  await expect(page.locator('.comment-marker')).toHaveText('1');
  await expect(tray.getByRole('checkbox', { name: 'Select comment 1' })).toBeChecked();
  await history.click();
  await tray.getByRole('button', { name: 'Copy for sending' }).click();
  await expect(tray.getByRole('status')).toContainText('Copied 1 comment');
  const prompt = await page.evaluate(() => navigator.clipboard.readText());
  expect(prompt).toContain('New feedback');
  expect(prompt).not.toContain('Old feedback');
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [
    { type: 'node.patch', artboardId: artboard.id, nodeId: anchor.nodeId, path: ['style', 'color'], value: 'blue' },
  ] });
  await expect(tray.locator('.comment-stale')).toHaveCount(0);
  await tray.getByRole('button', { name: 'Reopen comment' }).first().click();
  await expect(tray.getByText('2 open')).toBeVisible();
  await expect(tray.getByRole('button', { name: 'Resolved (3)' })).toBeVisible();
  await expect(tray.locator('.comment-stale')).toHaveText(['Target changed']);
  await expect(tray.getByRole('article').first()).toContainText('Old feedback 0');
  await expect(page.locator('.comment-marker')).toHaveCount(2);
  expect((await core.readCommentList(project, taskId)).openCount).toBe(2);
});
