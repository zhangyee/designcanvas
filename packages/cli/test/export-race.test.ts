import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openPublisher } from '../src/export/secure-publisher.js';
import { exportFixture } from './fixtures/export-artboards.js';

it('never writes canonical descendants after an already-held output parent is exchanged', async () => {
  const f = await exportFixture(); const root = await fs.realpath(f.root);
  const canonical = join(await fs.realpath(f.project), '.designcanvas'); const before = await fs.readdir(canonical, { recursive: true });
  const parent = join(root, 'output-parent'); const output = await openPublisher({ canonicalRoot: canonical, outputDirectory: join(parent, 'new', 'deep') });
  try {
    await fs.rename(parent, join(root, 'moved-parent')); await fs.symlink(canonical, parent);
    await expect(output.publish('board.png', Buffer.from('image'))).rejects.toMatchObject({ code: 'OUTPUT_DIRECTORY_MOVED', details: { rolledBack: true } });
    expect(await fs.readdir(canonical, { recursive: true })).toEqual(before);
  } finally { await output.close(); }
});

it('never publishes a prepared manifest into canonical storage after destination exchange', async () => {
  const f = await exportFixture(); const root = await fs.realpath(f.root);
  const canonical = join(await fs.realpath(f.project), '.designcanvas'); const before = await fs.readdir(canonical, { recursive: true });
  const outputDirectory = join(root, 'output'); const output = await openPublisher({ canonicalRoot: canonical, outputDirectory });
  try {
    await output.publish('board.png', Buffer.from('image')); const pending = await output.prepare('manifest.json', Buffer.from('{}'));
    const moved = join(root, 'moved-output'); await fs.rename(outputDirectory, moved); await fs.symlink(canonical, outputDirectory);
    await expect(pending.commit()).rejects.toMatchObject({ code: 'OUTPUT_DIRECTORY_MOVED', details: { rolledBack: true } });
    expect(await fs.readdir(canonical, { recursive: true })).toEqual(before); expect(await fs.readdir(moved)).toEqual([]);
  } finally { await output.close(); }
});
