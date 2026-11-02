import { test, expect, core, ids } from './fixture.js';
import { rootComponent } from '../src/editor/commands.js';
import type { Page } from '@playwright/test';

type Design = { project: core.ProjectContext; taskId: string; artboard: core.ArtboardDocumentV1 };
const node = (page: Page) => page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[0]}"]`);
const revision = async (design: Design) => (await core.readTask(design.project, design.taskId)).taskRevision;
async function nestedBoards(design: Design) {
  const board = structuredClone(design.artboard); const root = rootComponent(board);
  const children = root.components as core.JsonValue[];
  root.components = [{ tagName: 'section', attributes: { 'data-dc-id': ids[2]! }, style: { padding: '30px', width: '300px', height: '200px' }, components: [children[0]!] }, children[1]!];
  board.nodes.push({ id: ids[2]!, hidden: false, locked: false });
  const manifest = await core.readTask(design.project, design.taskId);
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: manifest.taskRevision, operations: [
    { type: 'artboard.replace', artboard: board },
    { type: 'artboard.create', variantId: manifest.variants[0]!.id, artboard: { ...structuredClone(design.artboard), id: crypto.randomUUID(), name: 'Third' } },
  ] });
}
async function activate(page: Page, name: string) {
  await page.getByRole('button', { name: `Edit ${name}`, exact: true }).click();
  await expect(page.getByLabel(`Editor: ${name}`, { exact: true })).toBeVisible();
  await expect(page.locator('.gjs-editor')).toHaveCount(1);
}

test('native parent-to-text double-clicks permit repeated commit, noop, cancel and A/B/C activation', async ({ page, design }) => {
  await nestedBoards(design); await design.open({ properties: false, view: 'initial' });
  for (let index = 0; index < 4; index++) {
    // The selected ancestor had its own native target listener. Previously this
    // child press began that transaction, then replaced its Gesto before dragEnd.
    await page.frameLocator('.gjs-frame').locator(`[data-dc-id="${ids[2]}"]`).click({ position: { x: 5, y: 5 } });
    await node(page).dblclick(); await expect(node(page)).toHaveAttribute('contenteditable', 'plaintext-only');
    await node(page).fill(`Edit ${index}`); await node(page).press('Enter');
    await expect.poll(() => revision(design)).toBe(index + 3);
    await expect(node(page)).not.toHaveAttribute('contenteditable');
    await node(page).dblclick(); await node(page).press('Enter');
    await node(page).dblclick(); await node(page).fill('Cancelled'); await node(page).press('Escape');
    await expect(node(page)).toHaveText(`Edit ${index}`); expect(await revision(design)).toBe(index + 3);
    await activate(page, 'Second'); await activate(page, 'Third'); await activate(page, 'Page');
    await expect(node(page)).toHaveText(`Edit ${index}`);
  }
  await expect(page.getByRole('alert')).toHaveCount(0);
});

for (const latest of ['Second', 'Third'] as const) test(`a native blur save preserves the latest passive ${latest} activation until canonical refresh settles`, async ({ page, design }) => {
  await nestedBoards(design); await design.open({ properties: false, view: 'initial' });
  await node(page).dblclick(); await expect(node(page)).toHaveAttribute('contenteditable', 'plaintext-only'); await node(page).fill('Saved before switching');
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }); let submitted = 0;
  await page.route('**/commands', async route => { if (route.request().postDataJSON().command === 'transaction apply') { submitted++; await held; } await route.continue(); });
  try {
    await page.getByRole('button', { name: 'Edit Second', exact: true }).click();
    await expect.poll(() => submitted).toBe(1);
    if (latest === 'Third') await page.getByRole('button', { name: 'Edit Third', exact: true }).click();
    await expect(page.getByLabel('Editor: Page', { exact: true })).toBeVisible();
    await expect(node(page)).toHaveText('Saved before switching'); expect(await revision(design)).toBe(2);
    await expect(page.locator('.gjs-editor')).toHaveCount(1);
  } finally { release(); }
  await expect(page.getByLabel(`Editor: ${latest}`, { exact: true })).toBeVisible();
  await expect(page.locator('.gjs-editor')).toHaveCount(1); expect(submitted).toBe(1); expect(await revision(design)).toBe(3);
  await activate(page, 'Page'); await expect(node(page)).toHaveText('Saved before switching');
});

test('a rejected blur save restores canonical text before honoring passive activation', async ({ page, design }) => {
  await nestedBoards(design); await design.open({ properties: false, view: 'initial' });
  await node(page).dblclick(); await expect(node(page)).toHaveAttribute('contenteditable', 'plaintext-only'); await node(page).fill('Rejected text');
  let release!: () => void; const held = new Promise<void>(resolve => { release = resolve; }); let submitted = 0;
  await page.route('**/commands', async route => {
    if (route.request().postDataJSON().command === 'transaction apply') { submitted++; await held; await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'NETWORK_ERROR', message: 'Save unavailable' } }) }); }
    else await route.continue();
  });
  try {
    await page.getByRole('button', { name: 'Edit Second', exact: true }).click(); await expect.poll(() => submitted).toBe(1);
    await expect(node(page)).toHaveText('Rejected text');
  } finally { release(); }
  await expect(page.getByLabel('Editor: Second', { exact: true })).toBeVisible();
  expect(submitted).toBe(1); expect(await revision(design)).toBe(2);
  await activate(page, 'Page'); await expect(node(page)).toHaveText('Layer 1');
  await node(page).dblclick(); await expect(node(page)).toHaveAttribute('contenteditable', 'plaintext-only'); await node(page).press('Escape');
});
