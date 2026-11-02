import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { openPublisher } from '../src/export/secure-publisher.js';
import { publishArtifacts } from '../src/export/publish.js';
import { interceptPublisherBridge } from './fixtures/publisher-bridge.js';
import { BridgeError } from '../src/export/filesystem-bridge.js';

const roots: string[] = []; const publishers: Awaited<ReturnType<typeof openPublisher>>[] = [];
afterEach(async () => { await Promise.all(publishers.splice(0).map(publisher => publisher.close())); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); vi.restoreAllMocks(); });
async function fixture(maximumFileBytes?: number) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'designcanvas-pdf-publish-'))); roots.push(root);
  const canonicalRoot = join(root, '.designcanvas'); await mkdir(canonicalRoot, { mode: 0o700 }); const outputDirectory = join(root, 'output');
  const output = await openPublisher({ canonicalRoot, outputDirectory, ...(maximumFileBytes ? { maximumFileBytes } : {}) }); publishers.push(output);
  return { root, outputDirectory, output };
}
it('rolls back held artifact identities after a later no-overwrite publication fails', async () => {
  const f = await fixture(); await writeFile(join(f.outputDirectory, 'blocked.pdf'), 'user file');
  await expect(publishArtifacts(f.output, [{ name: 'first.pdf', bytes: Buffer.from('first') }, { name: 'blocked.pdf', bytes: Buffer.from('blocked') }])).rejects.toMatchObject({ code: 'PUBLISH_FAILED', details: { aborted: true, rolledBack: true, affectedDestinations: [] } });
  expect(await readdir(f.outputDirectory)).toEqual(['blocked.pdf']); expect(await readFile(join(f.outputDirectory, 'blocked.pdf'), 'utf8')).toBe('user file');
});
it('reports the exact held artifact when rollback unlink fails', async () => {
  let blockUnlink = false;
  interceptPublisherBridge(async (op, forward) => { if (blockUnlink && op.op === 'unlink' && op.name === 'first.pdf') throw new BridgeError(13); return forward(); });
  const f = await fixture(); await writeFile(join(f.outputDirectory, 'blocked.pdf'), 'user file'); blockUnlink = true;
  await expect(publishArtifacts(f.output, [{ name: 'first.pdf', bytes: Buffer.from('first') }, { name: 'blocked.pdf', bytes: Buffer.from('blocked') }])).rejects.toMatchObject({ code: 'ROLLBACK_FAILED', details: { rolledBack: false, affectedDestinations: [join(f.outputDirectory, 'first.pdf')] } });
  expect(await readFile(join(f.outputDirectory, 'first.pdf'), 'utf8')).toBe('first');
});
it('honors each publisher byte policy without imposing an aggregate batch quota', async () => {
  const small = await fixture(8); await expect(small.output.prepare('small.pdf', Buffer.from('123456789'))).rejects.toMatchObject({ code: 'EXPORT_TOO_LARGE' });
  const large = await fixture(16);
  expect(await publishArtifacts(large.output, [{ name: 'first.pdf', bytes: Buffer.from('1234567890123456') }, { name: 'second.pdf', bytes: Buffer.from('1234567890123456') }])).toMatchObject({ rolledBack: false, affectedDestinations: [] });
  expect(await readFile(join(large.outputDirectory, 'second.pdf'), 'utf8')).toBe('1234567890123456');
});
