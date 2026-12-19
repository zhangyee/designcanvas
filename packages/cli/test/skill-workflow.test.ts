import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { artboard, brief, fixture } from './cli-fixture.js';

// Evidence is extracted from the current conversation, never inferred by this helper.
// The installed helper is the same executable prescribed by SKILL.md.
const statement = (quote: string) => ({ messageId: 'user-4', quote });
function gate(evidence: Record<string, unknown>) {
  const run = spawnSync(process.execPath, [resolve('skills/design/scripts/workflow.mjs')], { input: JSON.stringify({ schemaVersion: 1, ...evidence }), encoding: 'utf8' });
  expect(run.status, run.stderr).toBe(0);
  return JSON.parse(run.stdout);
}
const design = { intent: 'design', request: statement('/design a checkout'), contextInspected: true, missingAssets: [] };

it('ordinary frontend coding with optional design creates no task or canvas', () => {
  expect(gate({ intent: 'coding', request: statement('Fix checkout; a design draft is optional') })).toMatchObject({ next: 'ordinary-coding', cliCalls: [], applicationAuthorized: false });
});

it.each(['自己上网找或生成', 'network 或 placeholder 任选'])('ambiguous asset authority %s cannot select or fetch a source', quote => {
  expect(gate({ ...design, missingAssets: [{ purpose: 'Hero', choices: ['network-search', 'placeholder'], evidence: statement(quote) }] })).toMatchObject({ next: 'choose-assets', assetActions: [], cliCalls: [] });
});

it.each(['network-search', 'imagegen', 'placeholder'])('accepts one evidenced user selection: %s', mode => {
  expect(gate({ ...design, missingAssets: [{ purpose: 'Hero', selection: mode, evidence: statement(`Use ${mode} for Hero`) }] })).toMatchObject({ next: 'write-brief', assetActions: [{ purpose: 'Hero', mode }], cliCalls: ['brief set', 'brief show'] });
});

it('waits after writing/showing a specific brief, then permits its confirmed artboards through real CLI', async () => {
  const { cli } = await fixture(); await cli(['init']);
  const taskId = (await cli(['task', 'create'], { schemaVersion: 1, name: 'Checkout' })).envelope.data.taskId;
  const unconfirmed = gate({ ...design, taskId, missingAssets: [] });
  expect(unconfirmed.cliCalls).toEqual(['brief set', 'brief show']);
  expect((await cli(['brief', 'set'], { schemaVersion: 1, taskId, baseTaskRevision: 0, brief })).exitCode).toBe(0);
  const shown = (await cli(['brief', 'show'], { schemaVersion: 1, taskId })).envelope.data;
  expect(shown).toEqual(brief);
  const briefState = { taskId, revision: 1, written: true, shown: true };
  expect(gate({ ...design, taskId, brief: briefState })).toMatchObject({ next: 'confirm-brief', cliCalls: [] });
  expect((await cli(['artboard', 'list'], { schemaVersion: 1, taskId })).envelope.data).toEqual([]);
  const confirmed = gate({ ...design, taskId, brief: briefState, confirmation: { taskId, briefRevision: 1, evidence: statement('I confirm the checkout brief displayed above') } });
  expect(confirmed).toMatchObject({
    next: 'generate',
    cliCalls: ['brief set', 'variant create', 'artboard create', 'artboard list', 'task show', 'snapshot create', 'open'],
    applicationAuthorized: false,
  });
  await cli(['brief', 'set'], { schemaVersion: 1, taskId, baseTaskRevision: 1, brief: { ...brief, confirmed: true } });
  const variant = (await cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 2 })).envelope.data;
  const created = await cli(['artboard', 'create'], {
    schemaVersion: 1, taskId, baseTaskRevision: 3, variantId: variant.id,
    artboards: [{ ...artboard(), canvasGroup: 'Checkout' }],
  });
  expect(created.exitCode).toBe(0);
  expect((await cli(['artboard', 'list'], { schemaVersion: 1, taskId })).envelope.data).toHaveLength(1);
  const revision = created.envelope.data.revision;
  const saved = await cli(['snapshot', 'create'], {
    schemaVersion: 1, taskId, baseTaskRevision: revision, designScope: 'canvas', name: 'Initial checkout design',
  });
  expect(saved.envelope).toMatchObject({ ok: true, data: { name: 'v1.0.0 · Canvas · Initial checkout design', taskRevision: revision } });
});

it('stale, unshown, or future brief confirmation never generates', () => {
  for (const state of [{ written: false, shown: true, revision: 1 }, { written: true, shown: false, revision: 1 }, { written: true, shown: true, revision: 2 }]) {
    expect(gate({ ...design, taskId: 'checkout', brief: { taskId: 'checkout', ...state }, confirmation: { taskId: 'checkout', briefRevision: 1, evidence: statement('Confirmed') } }).cliCalls).not.toContain('artboard create');
  }
});

it('application writes require explicit apply intent and a named resolved task or snapshot', () => {
  for (const evidence of [design, { intent: 'implement', request: statement('Apply 刚才那个'), target: 'latest' }, { intent: 'implement', request: statement('Apply latest'), candidates: ['one', 'two'] }]) {
    expect(gate(evidence).applicationAuthorized).toBe(false);
  }
  for (const kind of ['task', 'snapshot']) expect(gate({ intent: 'implement', request: statement(`Apply ${kind} checkout-v1`), target: { kind, id: 'checkout-v1', namedByUser: true, resolved: true } })).toMatchObject({ next: 'implement', applicationAuthorized: true, canonicalWriteChannel: 'cli' });
});

it('requires an explicit asset inventory and fails closed on incomplete evidence', () => {
  expect(gate({ ...design, missingAssets: undefined })).toMatchObject({ next: 'choose-assets', cliCalls: [], assetActions: [] });
  for (const selection of [null, {}, { purpose: 'Hero', selection: 'network-search' }, { purpose: 'Hero', selection: 'imagegen', evidence: { quote: 'Go ahead' } }]) {
    expect(gate({ ...design, missingAssets: [selection] })).toMatchObject({ next: 'choose-assets', assetActions: [] });
  }
});

it.each(['placeholder', 'network-search'])('rejects duplicate missing-asset purposes with second selection %s, even after confirmation', selection => {
  const missingAssets = [
    { purpose: 'Hero', selection: 'placeholder', evidence: statement('Use a placeholder for Hero') },
    { purpose: 'Hero', selection, evidence: statement(`Use ${selection} for Hero`) },
  ];
  for (const confirmed of [false, true]) {
    const evidence = { ...design, missingAssets, ...(confirmed ? { taskId: 'checkout', brief: { taskId: 'checkout', revision: 1, written: true, shown: true }, confirmation: { taskId: 'checkout', briefRevision: 1, evidence: statement('Confirmed') } } : {}) };
    expect(gate(evidence)).toMatchObject({ next: 'choose-assets', assetActions: [], cliCalls: [] });
  }
});
