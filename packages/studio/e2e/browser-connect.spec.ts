import type { Page } from '@playwright/test';
import { runtimeToken } from '../../server/src/runtime.js';
import { core, expect, test } from './fixture.js';

async function claimConnection(tab: Page, design: { origin: string; project: core.ProjectContext }, taskId: string) {
  const authorization = `Bearer ${await runtimeToken(design.project)}`;
  await tab.goto(design.origin + '/connect');
  await expect(tab.getByRole('heading', { name: 'Open DesignCanvas Studio' })).toBeVisible();
  await expect(tab.locator('main')).toHaveAttribute('data-project', design.project.projectHash);
  const connectionId = await tab.locator('#connection-id').textContent();
  expect(connectionId).toMatch(/^[0-9a-f-]{36}$/);
  const claim = () => fetch(design.origin + '/internal/connect', {
    method: 'POST',
    headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ taskId, connectionId }),
  });
  expect((await claim()).ok).toBe(true);
  await expect(tab).toHaveURL(design.origin + '/studio?taskId=' + taskId);
  return claim;
}

test('an embedded browser opens the exact task and can reuse its local Studio tab', async ({ browser, page, design }) => {
  const attach = async (tab: Page, taskId: string) => {
    const claim = await claimConnection(tab, design, taskId);
    await expect(tab.getByRole('region', { name: 'Design canvas' })).toBeVisible();
    await expect.poll(async () => (await claim()).json()).toEqual({ opened: true });
  };
  await attach(page, design.taskId);
  await expect(page.locator('.gjs-editor')).toHaveCount(1);
  const other = await browser.newContext();
  try {
    expect((await other.request.get(page.url())).status()).toBe(401);
  } finally {
    await other.close();
  }
  const second = await core.createTask(design.project, { name: 'Same-tab second task' });
  const staleTab = await page.context().newPage();
  await attach(staleTab, design.taskId);
  await attach(page, second.taskId);
  await expect(page.getByText('Review your design brief', { exact: true })).toBeVisible();
  expect((await staleTab.reload())?.status()).toBe(403);
  await expect(staleTab.getByText('Same-tab second task', { exact: true })).toHaveCount(0);
  await staleTab.close();
});

test('a pending Studio bootstrap cannot attach to a different task opened by a second tab', async ({ page, design }) => {
  type PausedPage = Window & { resumeStudioSession?: () => void };
  await page.addInitScript(() => {
    if (location.pathname !== '/studio') return;
    const request = window.fetch.bind(window);
    window.fetch = async (...args) => {
      if (typeof args[0] === 'string' && new URL(args[0], location.href).pathname === '/session') {
        await new Promise<void>(resolve => { (window as PausedPage).resumeStudioSession = resolve; });
      }
      return request(...args);
    };
  });
  const firstClaim = await claimConnection(page, design, design.taskId);
  await page.waitForFunction(() => Boolean((window as PausedPage).resumeStudioSession));
  expect(await (await firstClaim()).json()).toEqual({ opened: false });
  const secondTask = await core.createTask(design.project, { name: 'Other tab task' });
  const secondTab = await page.context().newPage();
  try {
    const secondClaim = await claimConnection(secondTab, design, secondTask.taskId);
    await expect.poll(async () => (await secondClaim()).json()).toEqual({ opened: true });
    const bootstrap = page.waitForResponse(response => new URL(response.url()).pathname === '/session');
    await page.evaluate(() => (window as PausedPage).resumeStudioSession?.());
    expect((await bootstrap).status()).toBe(403);
    await expect(page.getByRole('heading', { name: 'Unable to open this design' })).toBeVisible();
    await expect(page.getByText('Other tab task', { exact: true })).toHaveCount(0);
    expect(await (await firstClaim()).json()).toEqual({ opened: false });
  } finally {
    await secondTab.close();
  }
});

for (const host of ['embedded', 'system']) test(`${host} Studio sees real blocks before a single drawing commit, including after reload`, async ({ page, design }) => {
  const { taskId, project, origin, artboard } = design;
  const authorization = 'Bearer ' + await runtimeToken(project);
  const drawingId = crypto.randomUUID();
  const draw = async (type: string, input = {}) => {
    const response = await fetch(origin + '/internal/draw', {
      method: 'POST', headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ type, taskId, drawingId, ...input }),
    });
    return await response.json();
  };
  const revision = async () => (await core.readTask(project, taskId)).taskRevision;
  if (host === 'embedded') {
    await claimConnection(page, design, taskId);
  } else {
    const post = async (path: string, data: object) => (await fetch(origin + path, {
      method: 'POST', headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ taskId, ...data }),
    })).json();
    const { url, connectionId } = await post('/internal/open', { browser: 'system' });
    await page.goto(url);
    await expect(page).toHaveURL(origin + '/studio?taskId=' + taskId);
    await expect.poll(() => post('/internal/connect', { connectionId })).toEqual({ opened: true });
  }
  const editor = page.locator('.gjs-frame');
  await editor.contentFrame().getByText('Layer 1', { exact: true }).waitFor();
  const original = await editor.elementHandle();
  const live = page.locator('iframe[title="Live drawing"]');
  const body = live.contentFrame().locator('body');
  const begin = { artboardId: artboard.id, baseTaskRevision: 1 };
  expect(await draw('begin', begin)).toMatchObject({ ok: true });
  const first = await draw('append', { index: 0, html: '<div>Uncommitted one</div>' });
  expect(first.data.visibleAt).toEqual(expect.any(Number));
  await expect(body).toContainText('Uncommitted one');
  expect(await revision()).toBe(1);
  expect(await draw('append', { index: 0, html: '<div>Duplicate</div>' })).toMatchObject({ ok: false });
  await expect(body).not.toContainText('Duplicate');
  const sheet = await live.elementHandle();
  const second = await draw('append', { index: 1, html: '<div>Uncommitted two</div>' });
  expect(second.data.visibleAt).toEqual(expect.any(Number));
  expect(await sheet!.evaluate(el => el.isConnected)).toBe(true);
  expect(await original!.evaluate(el => el.isConnected)).toBe(true);
  expect(await revision()).toBe(1);
  await page.reload();
  await expect(body).toContainText('Uncommitted two');
  await expect(body.getByText('Uncommitted one')).toHaveCount(1);
  expect(await draw('finish', { count: 2 })).toMatchObject({ ok: true, data: { revision: 2 } });
  await expect(live).toHaveCount(0);
  await expect(editor.contentFrame().locator('body')).toContainText('Uncommitted two');
  expect(await revision()).toBe(2);
});

test('cancellation and concurrent writes discard temporary blocks without overwriting the original', async ({ page, design }) => {
  const { taskId, project, origin, artboard } = design;
  const authorization = 'Bearer ' + await runtimeToken(project);
  const send = async (drawingId: string, type: string, input = {}) => {
    const response = await fetch(origin + '/internal/draw', {
      method: 'POST', headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ type, taskId, drawingId, ...input }),
    });
    return await response.json();
  };
  await design.open({ properties: false, view: 'initial' });
  const live = page.locator('iframe[title="Live drawing"]');
  for (const cancel of [true, false]) {
    const id = crypto.randomUUID();
    expect(await send(id, 'begin', { artboardId: artboard.id, baseTaskRevision: 1 })).toMatchObject({ ok: true });
    expect(await send(id, 'append', { index: 0, html: '<div>Discard me</div>' })).toMatchObject({ ok: true });
    await expect(live.contentFrame().locator('body')).toContainText('Discard me');
    if (cancel) expect(await send(id, 'cancel')).toMatchObject({ ok: true });
    else await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [
      { type: 'artboard.replace', artboard: { ...artboard, name: 'External edit' } },
    ] });
    await expect(live).toHaveCount(0);
    expect(await send(id, 'finish', { count: 1 })).toMatchObject({ ok: false });
    await expect(page.locator('.gjs-frame').contentFrame().locator('body')).not.toContainText('Discard me');
    expect((await core.readTask(project, taskId)).taskRevision).toBe(cancel ? 1 : 2);
  }
});

test('continuous drawing accepts bursts and records preview visibility before the only commit', async ({ page, design }) => {
  const { taskId, project, origin, artboard } = design;
  const authorization = 'Bearer ' + await runtimeToken(project);
  const drawingId = crypto.randomUUID();
  const send = async (type: string, input: object) => {
    const response = await fetch(origin + '/internal/draw', {
      method: 'POST', headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ type, taskId, drawingId, ...input }),
    });
    const body = await response.json();
    expect(body.ok).toBe(true);
    return body.data;
  };
  await claimConnection(page, design, taskId);
  await page.locator('.gjs-frame').contentFrame().getByText('Layer 1', { exact: true }).waitFor();
  await send('begin', { continuous: true, artboardId: artboard.id, baseTaskRevision: 1 });
  const live = page.locator('iframe[title="Live drawing"]').contentFrame().locator('body');
  for (let index = 0; index < 5; index++) {
    const data = await send('append', { index, html: '<div>Piece ' + index + '</div>' });
    expect(data.count).toBe(index + 1);
  }
  await expect(live).toContainText('Piece 4');
  expect((await core.readTask(project, taskId)).taskRevision).toBe(1);
  const seen = page.waitForResponse(response => response.url().endsWith('/drawing/seen') && response.request().postDataJSON().count === 6);
  await send('append', { index: 5, html: '<div>Piece 5</div>' });
  await seen;
  const nextSeen = page.waitForResponse(response => response.url().endsWith('/drawing/seen') && response.request().postDataJSON().count === 7);
  await send('append', { index: 6, html: '<div>Piece 6</div>' });
  await send('append', { index: 7, html: '<div style="position:absolute;left:5000px">Off-screen piece</div>' });
  await nextSeen;
  const result = await send('finish', { count: 8 });
  expect(result.revision).toBe(2);
  expect(result.timings).toHaveLength(8);
  expect(result.timings[5].visibleAt).toBeLessThanOrEqual(result.generationEndedAt);
  expect(result.timings[6].visibleAt).toBeLessThanOrEqual(result.generationEndedAt);
  expect(result.timings[7].visibleAt).toBeNull();
  await expect(page.locator('.gjs-frame').contentFrame().locator('body')).toContainText('Off-screen piece');
});

test('draw controls reveal a passive artboard, preserve the viewport and cancel only that draft', async ({ page, design }) => {
  const { taskId, project, origin } = design;
  const authorization = 'Bearer ' + await runtimeToken(project);
  const drawingId = crypto.randomUUID();
  const post = async (type: string, fields = {}) => {
    const response = await fetch(origin + '/internal/draw', {
      method: 'POST', headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ taskId, drawingId, type, ...fields }),
    });
    return response.json();
  };
  await claimConnection(page, design, taskId);
  await page.locator('.gjs-frame').contentFrame().getByText('Layer 1', { exact: true }).waitFor();
  const passive = page.locator('[data-dc-artboard]').nth(1);
  const id = await passive.getAttribute('data-dc-artboard');
  const world = page.locator('.canvas-world');
  await page.locator('.canvas-viewport').dispatchEvent('wheel', { deltaX: 4500, deltaY: 0 });
  const current = await world.evaluate(el => el.style.transform);
  expect(await post('begin', { artboardId: id, baseTaskRevision: 1, continuous: true, regions: [{ x: 180, y: 130, width: 220, height: 270, blocks: 3 }] })).toMatchObject({ ok: true });
  await expect(page.getByRole('button', { name: /Show drawing/ })).toContainText('Preparing');
  expect(await world.evaluate(el => el.style.transform)).toBe(current);
  await page.getByRole('button', { name: /Show drawing/ }).click();
  await expect(passive).toBeInViewport({ ratio: .9 });
  await expect(page.locator('.drawing-locator')).toHaveCount(0);
  await expect(passive.locator('.drawing-controls')).toBeVisible();
  expect(await post('append', { index: 0, html: '<div style="position:absolute;left:180px;top:130px;width:220px;height:90px">Live only</div>' })).toMatchObject({ ok: true });
  const layer = passive.locator('.drawing-layer');
  await expect(layer.locator('iframe').contentFrame().getByText('Live only')).toBeVisible();
  await expect(passive.locator('.drawing-status')).toContainText('1 / 3');
  await expect(layer.locator('.drawing-region')).toHaveCount(1);
  await expect(layer.locator('.drawing-cursor')).toBeVisible();
  const target = await layer.locator('iframe').contentFrame().getByText('Live only').boundingBox();
  const flash = await layer.locator('.drawing-flash').boundingBox();
  for (const key of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(flash![key] - target![key])).toBeLessThan(2);
  await expect(layer.locator('.drawing-cursor')).toHaveClass(/idle/);
  await expect(layer.locator('iframe').contentFrame().locator('body')).toHaveAttribute('data-drawn', '1');
  const original = page.locator('.gjs-frame');
  const editor = await original.elementHandle();
  await page.getByRole('button', { name: 'Stop and discard drawing' }).click();
  await expect(layer).toHaveCount(0);
  expect(await post('check')).toMatchObject({ ok: false, error: { code: 'DRAW_STALE' } });
  expect(await editor!.evaluate(el => el.isConnected)).toBe(true);
  expect((await core.readTask(project, taskId)).taskRevision).toBe(1);
});

test('committed drawing stays visible until the saved editor renders and is then editable', async ({ page, design }) => {
  const { taskId, project, origin, artboard } = design;
  const drawingId = crypto.randomUUID();
  const authorization = 'Bearer ' + await runtimeToken(project);
  const send = async (type: string, data: object) => {
    const response = await fetch(origin + '/internal/draw', { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify({ taskId, drawingId, type, ...data }) });
    const result = await response.json();
    expect(result.ok).toBe(true);
  };
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await claimConnection(page, design, taskId);
  const editor = page.locator('.gjs-frame').contentFrame();
  await editor.getByText('Layer 1', { exact: true }).waitFor();
  await send('begin', { artboardId: artboard.id, baseTaskRevision: 1, expectedCount: 1 });
  await send('append', { index: 0, html: '<div style="position:absolute;top:180px;left:210px;width:240px;height:50px">Flow complete</div>' });
  const preview = page.locator('.drawing-layer iframe').contentFrame().getByText('Flow complete');
  await expect(preview).toBeVisible();
  const rendered = await preview.getAttribute('data-dc-id');
  const before = await preview.boundingBox();
  let resume!: () => void;
  const hold = new Promise<void>(resolve => { resume = resolve; });
  await page.route('**/manifest', async route => { await hold; await route.continue(); });
  try {
    await send('finish', { count: 1 });
    await expect(page.locator('.drawing-status')).toContainText('Saving');
    await expect(preview).toBeVisible();
    await expect(editor.getByText('Flow complete')).toHaveCount(0);
  } finally { resume(); }
  await expect(page.locator('.drawing-layer')).toHaveCount(0);
  const saved = editor.getByText('Flow complete');
  await expect(saved).toHaveAttribute('data-dc-id', rendered!);
  const after = await saved.boundingBox();
  for (const key of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(before![key] - after![key])).toBeLessThan(2);
  await saved.click();
  await expect(editor.locator('.moveable-control-box').first()).toBeVisible();
});

test('serial mobile boards show preparation before content and keep completion only for saved revisions', async ({ page, design }) => {
  const { taskId, project, origin } = design;
  const authorization = 'Bearer ' + await runtimeToken(project);
  const variantId = (await core.readTask(project, taskId)).variants[0]!.id;
  await design.open({ properties: false, view: 'initial' });
  let revision = 1;
  for (const [index, name] of ['今日概览', '健康记录', '新增记录', '日历', '档案'].entries()) {
    const drawingId = crypto.randomUUID();
    const send = async (type: string, data = {}) => {
      const response = await fetch(origin + '/internal/draw', {
        method: 'POST', headers: { authorization, 'content-type': 'application/json' },
        body: JSON.stringify({ type, taskId, drawingId, ...data }),
      });
      const result = await response.json();
      expect(result.ok, JSON.stringify(result.error)).toBe(true);
      return result.data;
    };
    const start = await send('create', {
      baseTaskRevision: revision, variantId, expectedCount: 2,
      artboard: { name, semanticSlot: 'mobile-' + index, width: 390, height: 844, html: '<header>' + name + '</header>' },
    });
    expect(start.baseTaskRevision).toBe(++revision);
    const current = page.locator('[data-dc-artboard="' + start.artboardId + '"]');
    const status = current.locator('.drawing-status');
    if (index === 2) await page.reload();
    await expect(status).toHaveText('Preparing');
    await expect(page.locator('.drawing-completed')).toHaveCount(index);
    await expect(page.locator('.drawing-controls')).toHaveCount(1);
    // Avoid Playwright scrolling an offscreen transformed canvas to reach the header.
    const inView = await status.evaluate(el => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight;
    });
    if (!inView) {
      await expect(page.locator('.drawing-locator')).toContainText('Preparing');
      await page.locator('.drawing-locator').click();
    }
    await expect(status).toBeInViewport();
    const body = current.locator('.drawing-layer iframe').contentFrame().locator('body');
    await expect(body).toHaveText(name);
    await send('append', { index: 0, html: '<article>年糕</article>' });
    await expect(status).toHaveText('Drawing 1 / 2');
    await expect(body).toContainText('年糕');
    await expect(body).not.toContainText('健康管理');
    expect((await core.readTask(project, taskId)).taskRevision).toBe(revision);
    await send('append', { index: 1, html: '<footer>健康管理</footer>' });
    await expect(body).toContainText('健康管理');
    if (index === 4) {
      await current.getByRole('button', { name: 'Stop and discard drawing' }).click();
      await expect(current.locator('.drawing-controls')).toHaveCount(0);
      await expect(current.locator('.drawing-completed')).toHaveCount(0);
      expect((await core.readTask(project, taskId)).taskRevision).toBe(revision);
      break;
    }
    expect((await send('finish', { count: 2 })).revision).toBe(++revision);
    await expect(current.locator('.drawing-completed')).toHaveText('Completed');
    await expect(current.getByRole('button', { name: 'Focus ' + name })).toBeEnabled();
    await expect(current.getByRole('button', { name: 'Export ' + name })).toBeEnabled();
  }
  await page.reload();
  await expect(page.locator('.drawing-completed')).toHaveCount(4);
  const manifest = await core.readTask(project, taskId);
  const ref = manifest.variants[0]!.artboards.find(board => board.name === '新增记录')!;
  const saved = JSON.parse(Buffer.from(await core.getObject(core.openTask(project, taskId), ref.object)).toString());
  await core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: revision,
    operations: [{ type: 'artboard.replace', artboard: { ...saved, name: '已修改' } }] });
  await expect(page.locator('.drawing-completed')).toHaveCount(3);
});

test('dashed plans follow painted blocks and recover the next region on reload', async ({ page, design }) => {
  const { taskId, project, origin, artboard } = design;
  const drawingId = crypto.randomUUID();
  const authorization = 'Bearer ' + await runtimeToken(project);
  const send = async (type: string, data: object) => {
    const response = await fetch(origin + '/internal/draw', {
      method: 'POST', headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ taskId, drawingId, type, ...data }),
    });
    const result = await response.json();
    expect(result.ok, JSON.stringify(result.error)).toBe(true);
  };
  await design.open({ properties: false, view: 'initial' });
  await send('begin', {
    artboardId: artboard.id, baseTaskRevision: 1, continuous: true,
    regions: [
      { x: 80, y: 130, width: 300, height: 120, blocks: 2 },
      { x: 420, y: 130, width: 300, height: 120 },
    ],
  });
  const layer = page.locator('.drawing-layer');
  const regions = layer.locator('.drawing-region');
  const tip = layer.locator('.drawing-tip');
  await expect(regions).toHaveCount(2);
  await expect(tip).toBeVisible();
  await expect(tip).toHaveCSS('animation-name', 'drawing-hover');
  await expect(regions.first()).toHaveCSS('animation-name', 'drawing-trace');
  for (const region of await regions.all()) await expect(region).not.toHaveCSS('stroke-dasharray', 'none');
  const append = (index: number, x: number, y: number) => send('append', {
    index, html: '<div style="position:absolute;width:300px;height:60px;left:' + x + 'px;top:' + y + 'px">Item ' + index + '</div>',
  });
  await append(0, 80, 130);
  await expect(tip).toHaveCSS('animation-name', 'drawing-touch');
  await expect(regions).toHaveCount(2);
  await append(1, 80, 190);
  await expect(regions).toHaveCount(1);
  await expect(regions.first()).toHaveAttribute('x', '420');
  await page.reload();
  await expect(regions).toHaveCount(1);
  await expect(regions.first()).toHaveAttribute('data-active', 'true');
  await expect(tip).toHaveCSS('animation-name', 'drawing-hover');
  await expect.poll(async () => {
    const box = await regions.first().boundingBox(), cursor = await tip.boundingBox();
    return !!box && !!cursor && cursor.x > box.x && cursor.x < box.x + box.width && cursor.y > box.y && cursor.y < box.y + box.height;
  }).toBe(true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(tip).toHaveCSS('animation-name', 'none');
  await expect(regions.first()).toHaveCSS('animation-name', 'none');
  await append(2, 420, 130);
  await expect(layer.locator('.drawing-plan')).toHaveCount(0);
  await send('finish', { count: 3 });
  await expect(layer).toHaveCount(0);
  const saved = await core.ensureArtboardProjection(project, taskId, artboard.id);
  expect(saved).toContain('Item 2');
  expect(saved).not.toMatch(/drawing-(plan|cursor|region)/);
});

test('paints multiple roots and nested marks in place, then catches up on the next block', async ({ page, design }) => {
  const { taskId, project, origin, artboard } = design;
  const authorization = 'Bearer ' + await runtimeToken(project);
  const drawingId = crypto.randomUUID();
  const send = async (type: string, data = {}) => {
    const response = await fetch(origin + '/internal/draw', {
      method: 'POST', headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ taskId, drawingId, type, ...data }),
    });
    const result = await response.json();
    expect(result.ok, JSON.stringify(result.error)).toBe(true);
    return result.data;
  };
  await design.open({ properties: false, view: 'initial' });
  await send('begin', { artboardId: artboard.id, baseTaskRevision: 1, regions: [
    { x: 120, y: 120, width: 460, height: 180 }, { x: 120, y: 340, width: 460, height: 100 },
  ] });
  const layer = page.locator('.drawing-layer');
  const doc = layer.locator('iframe').contentFrame();
  await expect(doc.getByText('Layer 1')).toBeVisible();
  const marks = Array.from({ length: 16 }, (_, i) =>
    '<g><rect width="16" height="16" x="' + (i * 25) + '" y="10" fill="#fda"/></g>').join('');
  const first = await send('append', { index: 0, html:
    '<section style="position:absolute;left:120px;top:120px;width:460px;height:120px;background:#234">' +
    '<svg width="400" height="40">' + marks + '</svg><div>Caption</div></section>' +
    '<div style="position:absolute;left:120px;top:250px;width:360px;height:50px">Second root</div>',
  });
  expect(first.visibleAt).toEqual(expect.any(Number));
  await expect(layer.locator('.drawing-region')).toHaveCount(2);
  const seats = doc.locator('section svg g');
  await expect(seats.first()).toHaveCSS('opacity', '1');
  await expect(seats.last()).toHaveCSS('opacity', '0');
  const tail = doc.getByText('Second root');
  await expect(tail).toHaveCSS('clip-path', /100%/);
  await expect.poll(async () => layer.evaluate(el => {
    const x = parseFloat((el.querySelector('.drawing-cursor') as HTMLElement).style.left);
    return x > 172 && x < 495;
  })).toBe(true);
  const next = await send('append', { index: 1, html: '<div style="position:absolute;left:120px;top:340px;width:460px;height:100px">Next</div>' });
  expect(next.visibleAt).toEqual(expect.any(Number));
  await expect(tail).toHaveCSS('clip-path', 'none');
  await expect(seats.last()).toHaveCSS('opacity', '1');
  await expect(layer.locator('.drawing-region')).toHaveCount(1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(layer.locator('.drawing-region')).toHaveCount(0);
  await expect(doc.getByText('Next')).toHaveCSS('clip-path', 'none');
  expect(await doc.locator('body').evaluate(body => body.getAnimations({ subtree: true }).length)).toBe(0);
  await send('finish', { count: 2 });
  await expect(layer).toHaveCount(0);
  const saved = await core.ensureArtboardProjection(project, taskId, artboard.id);
  expect(saved).toContain('Second root');
  expect(saved).not.toContain('inset(');
});
