import { randomUUID } from 'node:crypto';
import { delimiter, join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { importArtboardHtml } from '@designcanvas/core';
import { generateDrawing } from '../src/draw-generation.js';
import { artboard, fixture } from './cli-fixture.js';

const input = {
  schemaVersion: 1, artboardId: randomUUID(), baseTaskRevision: 1, browser: 'orca', prompt: 'Labels',
  expectedCount: 2, templates: { label: '<div>{0}</div>' },
};

async function collect(source: AsyncIterable<unknown>) {
  const items: unknown[] = [];
  for await (const item of source) items.push(item);
  return items;
}

function stream(...chunks: string[]) {
  return async function* () { yield* chunks; };
}

it('expands split records as they arrive and requires clean completion', async () => {
  const drawing = generateDrawing(input, stream('["label",', '"a<b"]\n["label",3]\n["en', 'd"]'));
  expect((await drawing.next()).value).toMatchObject({ artboardId: input.artboardId });
  expect((await drawing.next()).value).toEqual({ html: '<div>a&lt;b</div>' });
  expect((await drawing.next()).value).toEqual({ html: '<div>3</div>' });
  expect((await drawing.next()).value).toEqual({ finish: true });
  expect((await drawing.next()).done).toBe(true);
  const { templates, ...direct } = input;
  const records = await collect(generateDrawing(direct, stream('<div>one</div>\n<div>two</div>\n["end"]\n')));
  expect(records.at(-1)).toEqual({ finish: true });
});

it('never yields finish after cancellation even if the model sent its end marker', async () => {
  const controller = new AbortController();
  const drawing = generateDrawing(input, stream('["label",1]\n["label",2]\n["end"]\n'), controller.signal);
  await drawing.next();
  await drawing.next();
  await drawing.next();
  controller.abort(new Error('Stopped'));
  await expect(drawing.next()).rejects.toThrow('Stopped');
});

it.each([
  '["label",1]\n["label",2]', '["label",1]\n["end"]', '["unknown",1]\n',
  '["label",1]\n["label",2]\n["end"]\n["label",3]\n', '["label"]\n', '{"finish":true}\n',
  '["label",1,2]\n', '["label",{}]\n', '["label",1]\n["label",2]\n["label",3]\n',
])('rejects incomplete or invalid model output %s', async text => {
  await expect(collect(generateDrawing(input, stream(text)))).rejects.toMatchObject({ code: 'DRAW_INVALID_OUTPUT' });
});

it('drops provisional elements on interrupted or divergent Codex output and never retries a model call', async () => {
  const f = await fixture();
  await f.cli(['init']);
  const { taskId } = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Stream' })).envelope.data;
  const board = importArtboardHtml(artboard());
  const create = await f.cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 0, artboards: [board] });
  expect(create.exitCode).toBe(0);
  const source = `#!/usr/bin/env node
const send = event => console.log(JSON.stringify(event));
const base = {threadId:'fixture',turnId:'one'};
const text = '["label","One"]\\n["label","Two"]\\n["end"]';
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const {id,params}=JSON.parse(line);
  if(id===1) send({id,result:{}});
  if(id===2) {
    if(!params.ephemeral || params.environments.length || params.sandbox!=='read-only') process.exit(2);
    send({id,result:{thread:{id:base.threadId}}});
  }
  if(id===3) {
    send({id,result:{turn:{id:base.turnId}}});
    send({method:'item/agentMessage/delta',params:{...base,itemId:'msg',delta:text}});
    if(process.env.FIXTURE_CASE==='interrupt')process.exit(0);
    const final=process.env.FIXTURE_CASE==='changed' ? text+' extra' : text;
    send({method:'item/completed',params:{...base,item:{type:'agentMessage',id:'msg',text:final}}});
    send({method:'turn/completed',params:{threadId:base.threadId,turn:{id:'one',status:'completed'}}});
  }
});
`;
  await writeFile(join(f.root, 'codex'), source, { mode: 0o700 });
  vi.stubEnv('PATH', f.root + delimiter + process.env.PATH);
  try {
    await f.cli(['open'], { schemaVersion: 1, taskId, browser: 'codex' });
    for (const scenario of ['interrupt', 'changed', 'success']) {
      vi.stubEnv('FIXTURE_CASE', scenario);
      const result = await f.cli(['draw', 'generate', '--task', taskId], { ...input, artboardId: board.id });
      if (scenario === 'success') expect(result.envelope.data, result.stderr).toMatchObject({ revision: 2, timings: [{ visibleAt: null }, { visibleAt: null }] });
      else expect(result.envelope.error).toMatchObject({ code: 'DRAW_MODEL_FAILED' });
      const saved = (await f.cli(['task', 'show'], { schemaVersion: 1, taskId })).envelope.data;
      expect(saved.taskRevision).toBe(scenario === 'success' ? 2 : 1);
    }
  } finally { vi.unstubAllEnvs(); await f.cli(['stop']); }
}, process.env.CI ? undefined : 30_000);

it('derives the required number of records from grouped regions', async () => {
  const regions = [{ x: 5, y: 30, width: 100, height: 50, blocks: 2 }];
  const planned = { ...input, expectedCount: undefined, regions };
  const records = await collect(generateDrawing(planned, stream('["label",1]\n["label",2]\n["end"]')));
  expect(records[0]).toMatchObject({ regions, expectedCount: 2 });
  await expect(collect(generateDrawing(planned, stream('["label",1]\n["end"]')))).rejects.toMatchObject({ code: 'DRAW_INVALID_OUTPUT' });
});
