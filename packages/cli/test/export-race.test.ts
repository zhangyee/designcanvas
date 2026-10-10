import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { executeOffline } from '../src/offline-client.js';
import { exportFixture } from './fixtures/export-artboards.js';

vi.mock('node:fs/promises', async importOriginal => ({ ...await importOriginal<typeof import('node:fs/promises')>() }));
afterEach(() => vi.restoreAllMocks());

it('never creates canonical descendants when a parent is exchanged at a CLI mkdir boundary', async () => {
  const f = await exportFixture(); const root = await fs.realpath(f.root);
  const canonical = join(await fs.realpath(f.project), '.designcanvas');
  const before = await fs.readdir(canonical, { recursive: true });
  const parent = join(root, 'output-parent'); await fs.mkdir(parent);
  const outputDirectory = join(parent, 'new', 'deep'); const mkdir = fs.mkdir;
  vi.spyOn(fs, 'mkdir').mockImplementation(async (path, options) => {
    if (String(path) === outputDirectory) {
      await fs.rename(parent, join(root, 'moved-parent'));
      await fs.symlink(canonical, parent);
    }
    return mkdir(path, options as never);
  });
  try { await executeOffline('export png', { schemaVersion: 1, taskId: f.taskId, outputDirectory }, f.project, { runtimeRoot: f.runtime }); }
  catch (error) { expect(error).toMatchObject({ code: 'UNSAFE_PATH' }); }
  expect(await fs.readdir(canonical, { recursive: true })).toEqual(before);
}, 30000);

it('never publishes a manifest into canonical storage at a CLI open boundary', async () => {
  const f = await exportFixture(); const root = await fs.realpath(f.root);
  const canonical = join(await fs.realpath(f.project), '.designcanvas');
  const before = await fs.readdir(canonical, { recursive: true });
  const outputDirectory = join(root, 'output'); const open = fs.open;
  vi.spyOn(fs, 'open').mockImplementation(async (path, flags, mode) => {
    if (String(path).startsWith(`${outputDirectory}/.manifest-`)) {
      await fs.rename(outputDirectory, join(root, 'moved-output'));
      await fs.symlink(canonical, outputDirectory);
    }
    return open(path, flags, mode);
  });
  const report = await executeOffline('export png', { schemaVersion: 1, taskId: f.taskId, outputDirectory }, f.project, { runtimeRoot: f.runtime });
  expect(report).toMatchObject({ results: [{ ok: true }, { ok: true }] });
  expect(await fs.readdir(canonical, { recursive: true })).toEqual(before);
}, 30000);
