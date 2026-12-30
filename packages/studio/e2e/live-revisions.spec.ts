import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { core, expect, ids, test } from './fixture.js';

function stream(project: core.ProjectContext, taskId: string) {
  const child = spawn(process.execPath, [
    resolve('skills/design/scripts/designcanvas.mjs'), 'draw', 'stream', '--project', project.root, '--task', taskId, '--input', '-', '--json',
  ], { env: { ...process.env, HOME: project.root, DESIGNCANVAS_RUNTIME_ROOT: project.runtimeRoot } });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const closed = once(child, 'close');
  async function send(record: object) {
    child.stdin.write(JSON.stringify(record) + '\n');
    const line = await lines.next();
    if (line.done) throw new Error(stderr || 'Drawing process closed unexpectedly');
    const envelope = JSON.parse(line.value);
    expect(envelope, stderr).toMatchObject({ ok: true });
    return envelope.data;
  }
  return { send, async close() { child.stdin.end(); await closed; } };
}

test('Skill previews edits without checkVisibility and restores them on reload before a single commit', async ({ design, page }) => {
  const { project, taskId, artboard } = design;
  await page.addInitScript(() => Object.defineProperty(Element.prototype, 'checkVisibility', { configurable: true, value: undefined }));
  await design.open();
  const editor = page.locator('.gjs-frame').contentFrame().locator('body');
  const live = page.locator('iframe[title="Live drawing"]');
  const body = live.contentFrame().locator('body');
  const cli = stream(project, taskId);
  try {
    await cli.send({ schemaVersion: 1, artboardId: artboard.id, baseTaskRevision: 1, mode: 'edit', expectedCount: 3 });
    await expect(body).toContainText('Layer 1');
    const first = await cli.send({ edit: { nodeId: ids[0], text: 'Pay <now>', style: { color: '#2048de', width: '220px' } } });
    expect(first.visibleAt).toEqual(expect.any(Number));
    await expect(page.locator('.drawing-status')).toHaveText('Editing 1 / 3');
    await expect(body).toContainText('Pay <now>');
    await expect(body.locator('[data-dc-id="' + ids[0] + '"]')).toHaveCSS('width', '220px');
    await expect(editor).toContainText('Layer 1');
    await cli.send({ edit: { nodeId: ids[1], html: '<section><strong>Summary</strong></section>' } });
    await expect(body.locator('section strong')).toHaveText('Summary');
    await page.reload();
    await expect(body).toContainText('Pay <now>');
    await expect(body.locator('section strong')).toHaveCount(1);
    expect((await core.readTask(project, taskId)).taskRevision).toBe(1);
    await cli.send({ edit: { nodeId: ids[1], style: { display: 'flex', gap: '10px' } } });
    await expect(body.locator('section')).toHaveCSS('display', 'flex');
    expect(await cli.send({ finish: true })).toMatchObject({ revision: 2 });
    await expect(live).toHaveCount(0);
    await expect(editor).toContainText('Pay <now>');
    await expect(editor.locator('section strong')).toHaveText('Summary');
    await expect(editor.locator('section')).toHaveCSS('gap', '10px');
    expect((await core.readTask(project, taskId)).taskRevision).toBe(2);
  } finally { await cli.close(); }
});

test('Stop restores deleted elements and a redraw replaces the original only on finish', async ({ design, page }) => {
  const { project, taskId, artboard } = design;
  await design.open();
  const header = { schemaVersion: 1, artboardId: artboard.id, baseTaskRevision: 1 };
  const editor = page.locator('.gjs-frame').contentFrame().locator('body');
  const live = page.locator('iframe[title="Live drawing"]');
  const body = live.contentFrame().locator('body');
  const edit = stream(project, taskId);
  try {
    await edit.send({ ...header, mode: 'edit' });
    await edit.send({ edit: { nodeId: ids[0], remove: true } });
    await expect(body).toContainText('Layer 2');
    await expect(body).not.toContainText('Layer 1');
    await page.getByRole('button', { name: 'Stop and discard drawing' }).click();
    await expect(live).toHaveCount(0);
    await expect(editor).toContainText('Layer 1');
    expect((await core.readTask(project, taskId)).taskRevision).toBe(1);
  } finally { await edit.close(); }
  const redraw = stream(project, taskId);
  try {
    await redraw.send({ ...header, mode: 'redesign', expectedCount: 2 });
    await expect(body).toContainText('Layer 1');
    await redraw.send({ html: '<header>Reworked</header>' });
    await expect(body).not.toContainText('Layer 1');
    await expect(page.locator('.drawing-status')).toHaveText('Redrawing 1 / 2');
    await redraw.send({ html: '<main>Details</main>' });
    await expect(body).toContainText('Reworked');
    await expect(body).toContainText('Details');
    expect((await core.readTask(project, taskId)).taskRevision).toBe(1);
    expect(await redraw.send({ finish: true })).toMatchObject({ revision: 2 });
    await expect(live).toHaveCount(0);
    await expect(editor).not.toContainText('Layer 1');
    await expect(editor).toContainText('Details');
    const task = await core.readTask(project, taskId);
    expect(task.variants[0]!.artboards[0]!.id).toBe(artboard.id);
  } finally { await redraw.close(); }
});
