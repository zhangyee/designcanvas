import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { setup } from './transaction-fixture.js';
import { child } from './transaction-process.js';

it('serializes cross-process writes and rejects the loser of a same-field race', async () => {
  const { project, taskId, patch } = await setup();
  const run = (value: string) => child(project, `
    try {
      const result = await core.applyTransaction(project, ${JSON.stringify(patch(1, 'color', value))});
      console.log(JSON.stringify(result));
    } catch (error) {
      console.log(JSON.stringify({ code: error.code }));
    }
    process.disconnect();
  `).exited;
  const results = (await Promise.all([run('red'), run('blue')])).map(result => {
    expect(result.code, result.stderr).toBe(0);
    return JSON.parse(result.stdout);
  });
  expect(results.filter(result => result.revision === 2)).toHaveLength(1);
  expect(results.filter(result => result.code === 'REVISION_CONFLICT')).toHaveLength(1);
  expect((await core.readTask(project, taskId)).taskRevision).toBe(2);
});
it('holds exclusion across the commit boundary while a second process waits', async () => {
  const { project, taskId, patch } = await setup();
  const first = child(project, `await core.applyTransaction(project, ${JSON.stringify(patch(1, 'color', 'red'))}, { async onCommitPhase(phase) { if(phase === 'before-manifest-rename') { process.send('held'); await new Promise(resolve => process.once('message', resolve)); } } }); process.disconnect();`);
  await once(first.process, 'message');
  const second = child(project, `process.send('starting'); try { const result = await core.applyTransaction(project, ${JSON.stringify(patch(1, 'color', 'blue'))}); console.log(JSON.stringify(result)); } catch(error) { console.log(JSON.stringify({code:error.code})); } process.disconnect();`);
  await once(second.process, 'message');
  await setTimeout(25);
  expect((await core.readTask(project, taskId)).taskRevision).toBe(1);
  first.process.send('release');
  expect((await first.exited).code).toBe(0);
  expect(JSON.parse((await second.exited).stdout)).toEqual({ code: 'REVISION_CONFLICT' });
  expect((await core.readTask(project, taskId)).taskRevision).toBe(2);
});
it('shares task exclusion with lifecycle operations and keeps runtime out of canonical data', async () => {
  const { project, taskId } = await setup();
  const results = await Promise.allSettled([core.applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision: 1, operations: [{ type: 'task.rename', name: 'Other' }] }), core.renameTask(project, taskId, 'New', 1)]);
  expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
  expect((await core.readTask(project, taskId)).taskRevision).toBe(2);
  const { readdir } = await import('node:fs/promises');
  expect(await readdir(project.dataRoot)).not.toContain('.lifecycle-lock');
});
