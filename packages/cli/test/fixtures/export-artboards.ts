import { fixture, artboard } from '../cli-fixture.js';
export async function exportFixture(fakeOrca = true) {
  const f = await fixture(false, { fakeOrca }); await f.cli(['init']);
  const taskId = (await f.cli(['task', 'create'], { schemaVersion: 1, name: 'Export' })).envelope.data.taskId;
  const variantId = (await f.cli(['variant', 'create'], { schemaVersion: 1, taskId, baseTaskRevision: 0 })).envelope.data.id;
  await f.cli(['artboard', 'create'], { schemaVersion: 1, taskId, variantId, baseTaskRevision: 1, artboards: [artboard('Desktop'), { ...artboard('Mobile'), width: 390, height: 844 }] });
  const boards = (await f.cli(['artboard', 'list'], { schemaVersion: 1, taskId })).envelope.data;
  return { ...f, taskId, boards };
}
