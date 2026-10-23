import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';
import { openProject, readTask, openTask, getObject } from '@designcanvas/core';
import { fixture } from './cli-fixture.js';
const run = promisify(execFile);
it('creates three styled local synthetic boards through the packaged CLI and reports paths without a session secret', async () => {
  const setup = await fixture(); const script = resolve('scripts/studio-reference-demo.mjs');
  const result = await run(process.execPath, [script, setup.project], { env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: setup.runtime } });
  const report = JSON.parse(result.stdout) as { projectRoot: string; taskId: string; taskPath: string };
  expect(report.projectRoot).toBe(setup.project); expect(report.taskPath).toContain(report.taskId);
  expect(result.stdout).not.toMatch(/https?:|token|csrf|session/i);
  const project = openProject(setup.project, { runtimeRoot: setup.runtime }); const task = await readTask(project, report.taskId);
  const boards = task.variants.flatMap(variant => variant.artboards); expect(boards).toHaveLength(3);
  const brief = JSON.parse(Buffer.from(await getObject(openTask(project, task.taskId), task.briefObject!)).toString());
  expect(brief.confirmed).toBe(true); expect(brief.goal).toMatch(/synthetic|demo/i); expect(brief.contentAssumptions.length).toBeGreaterThan(0);
  const widths = [];
  for (const board of boards) {
    const canonical = JSON.parse(Buffer.from(await getObject(openTask(project, task.taskId), board.object)).toString()); widths.push(canonical.width);
    const projection = await setup.cli(['artboard', 'export-html'], { schemaVersion: 1, taskId: task.taskId, artboardId: board.id });
    expect(projection.exitCode).toBe(0); expect(projection.envelope.data.html).toContain('font-family');
    expect(projection.envelope.data.html).not.toMatch(/https?:\/\/|<script/i);
  }
  expect(new Set(widths).size).toBe(3); expect(Math.max(...widths)).toBe(800);
  await expect(run(process.execPath, [script, setup.project], { env: { ...process.env, DESIGNCANVAS_RUNTIME_ROOT: setup.runtime } })).rejects.toThrow(/empty/i);
  expect((await readTask(project, task.taskId)).taskRevision).toBe(task.taskRevision);
});
