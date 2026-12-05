import { chmod, link, symlink, unlink, rename, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { DesignCanvasError } from '@designcanvas/core';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { interceptPublisherBridge } from './fixtures/publisher-bridge.js';
import { BridgeError } from '../src/export/filesystem-bridge.js';
import { openPublisher } from '../src/export/secure-publisher.js';
const roots: string[] = []; const outputs: Awaited<ReturnType<typeof openPublisher>>[] = [];
afterEach(async () => { for (const output of outputs.splice(0)) await output.close(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); vi.restoreAllMocks(); });
async function fixture() {
 const root = await realpath(await mkdtemp(join(tmpdir(), 'replacement-'))); roots.push(root);
 const canonicalRoot = join(root, '.designcanvas'), outputDirectory = join(root, 'out');
 await mkdir(canonicalRoot); await mkdir(outputDirectory); await writeFile(join(outputDirectory, 'export.pdf'), 'original', { mode: 0o644 });
 const output = await openPublisher({ canonicalRoot, outputDirectory, overwrite: true }); outputs.push(output); return { root, outputDirectory, output };
}
it('retains a 0644 original through finish and restores it on abort', async () => {
 const { output, outputDirectory } = await fixture(); expect(await output.inspect(['export.pdf'])).toEqual(['export.pdf']);
 await output.publish('export.pdf', Buffer.from('new')); await output.finish();
 expect(await readFile(join(outputDirectory, 'export.pdf'), 'utf8')).toBe('new');
 const stage = (await readdir(outputDirectory)).find(name => name.startsWith('.export-'))!;
 expect(await readFile(join(outputDirectory, stage, (await readdir(join(outputDirectory, stage)))[0]!), 'utf8')).toBe('original');
 expect(await output.abort(new DesignCanvasError('TEST', 'abort'))).toMatchObject({ code: 'TEST', details: { rolledBack: true } });
 expect(await readFile(join(outputDirectory, 'export.pdf'), 'utf8')).toBe('original');
});
it('finalizes replacements once and rejects further publication', async () => {
 const { output, outputDirectory } = await fixture(); await output.inspect(['export.pdf']); await output.publish('export.pdf', Buffer.from('new'));
 await output.finalize(); await output.finalize(); expect(await readdir(outputDirectory)).toEqual(['export.pdf']);
 await expect(output.publish('later', Buffer.from('no'))).rejects.toMatchObject({ code: 'PUBLISHER_FINALIZED' });
});
it('refuses in-place edits after inspection without destroying them', async () => {
 const { output, outputDirectory } = await fixture(); await output.inspect(['export.pdf']); await writeFile(join(outputDirectory, 'export.pdf'), 'changed');
 await expect(output.publish('export.pdf', Buffer.from('new'))).rejects.toMatchObject({ code: 'OUTPUT_SOURCE_CHANGED' });
 expect(await readFile(join(outputDirectory, 'export.pdf'), 'utf8')).toBe('changed');
});
it.each(['appeared', 'uninspected'])('keeps %s targets create-only despite overwrite mode', async kind => {
 const { output, outputDirectory } = await fixture();
 await output.inspect(kind === 'appeared' ? ['new.pdf'] : ['export.pdf']); await writeFile(join(outputDirectory, 'new.pdf'), 'unexpected');
 await expect(output.publish('new.pdf', Buffer.from('new'))).rejects.toMatchObject({ code: 'DESTINATION_EXISTS' });
 expect(await readFile(join(outputDirectory, 'new.pdf'), 'utf8')).toBe('unexpected');
});
it.each(['symlink', 'directory', 'hardlink', 'mode', 'acl'])('rejects unsafe existing %s before replacement', async kind => {
 const { output, outputDirectory, root } = await fixture(); const path = join(outputDirectory, 'export.pdf');
 if (kind === 'symlink') { await rename(path, join(root, 'original')); await symlink(join(root, 'original'), path); }
 if (kind === 'directory') { await unlink(path); await mkdir(path); }
 if (kind === 'hardlink') await link(path, join(root, 'alias'));
 if (kind === 'mode') await chmod(path, 0o666);
 if (kind === 'acl') await promisify(execFile)('/bin/chmod', ['+a', 'everyone allow write', path]);
 await expect(output.inspect(['export.pdf'])).rejects.toMatchObject({ code: 'UNSAFE_PATH' });
});
it.each(['removed', 'replaced', 'mode', 'acl'])('rejects a target %s after inspection', async kind => {
 const { output, outputDirectory, root } = await fixture(); const path = join(outputDirectory, 'export.pdf'); await output.inspect(['export.pdf']);
 if (kind === 'removed') await unlink(path);
 if (kind === 'replaced') { await rename(path, join(root, 'original')); await writeFile(path, 'unrelated'); }
 if (kind === 'mode') await chmod(path, 0o666);
 if (kind === 'acl') await promisify(execFile)('/bin/chmod', ['+a', 'everyone allow write', path]);
 await expect(output.publish('export.pdf', Buffer.from('new'))).rejects.toMatchObject({ details: { rolledBack: true } });
 if (kind === 'replaced') expect(await readFile(path, 'utf8')).toBe('unrelated');
});
it('the native swap owner rejects a destination changed after the Node precheck', async () => {
 const { output, outputDirectory, root } = await fixture(); const path = join(outputDirectory, 'export.pdf');
 // Interception must precede publisher creation; this fixture is only the path owner.
 await output.close();
 interceptPublisherBridge(async (op, forward) => {
  if (op.op === 'swap') { await rename(path, join(root, 'original')); await writeFile(path, 'racer'); }
  return forward();
 });
 const held = await openPublisher({ canonicalRoot: join(root, '.designcanvas'), outputDirectory, overwrite: true }); outputs.push(held);
 await held.inspect(['export.pdf']); await expect(held.publish('export.pdf', Buffer.from('new'))).rejects.toMatchObject({ code: 'OUTPUT_SOURCE_CHANGED' });
 expect(await readFile(path, 'utf8')).toBe('racer'); expect(await readFile(join(root, 'original'), 'utf8')).toBe('original');
});
it.each(['remove', 'replace', 'edit'])('retains the original backup when rollback destination is changed: %s', async kind => {
 const { output, outputDirectory } = await fixture(); const path = join(outputDirectory, 'export.pdf');
 await output.inspect(['export.pdf']); await output.publish('export.pdf', Buffer.from('new'));
 if (kind !== 'edit') await unlink(path); if (kind !== 'remove') await writeFile(path, 'unrelated');
 const outcome = await output.abort(new DesignCanvasError('TEST', 'abort')); expect(outcome).toMatchObject({ code: 'ROLLBACK_FAILED', details: { rolledBack: false } });
 await output.close(); const affected = (outcome.details as { affectedDestinations: string[] }).affectedDestinations;
 const backup = affected.find(value => value.includes('/.export-'))!; expect(await readFile(backup, 'utf8')).toBe('original');
 if (kind !== 'remove') expect(await readFile(path, 'utf8')).toBe('unrelated');
});
it('reports committed successful bytes when original-backup disposal fails', async () => {
 let armed = false; interceptPublisherBridge(async (op, forward) => { if (armed && op.op === 'unlink' && String(op.name).startsWith('payload-')) throw new BridgeError(13); return forward(); });
 const { output, outputDirectory } = await fixture(); await output.inspect(['export.pdf']); await output.publish('export.pdf', Buffer.from('new')); armed = true;
 await expect(output.finalize()).rejects.toMatchObject({ code: 'CLEANUP_FAILED', details: { committed: true, rolledBack: false } });
 await expect(output.finalize()).rejects.toMatchObject({ code: 'CLEANUP_FAILED' });
 expect(await output.abort(new DesignCanvasError('TEST', 'abort'))).toMatchObject({ code: 'CLEANUP_FAILED' });
 await output.close(); expect(await readFile(join(outputDirectory, 'export.pdf'), 'utf8')).toBe('new');
 const stage = (await readdir(outputDirectory)).find(name => name.startsWith('.export-'))!; expect(await readFile(join(outputDirectory, stage, (await readdir(join(outputDirectory, stage)))[0]!), 'utf8')).toBe('original');
});
it('restores originals when finalization sync fails before commit', async () => {
 let armed = false; interceptPublisherBridge(async (op, forward) => { if (armed && op.op === 'sync') { armed = false; throw new BridgeError(5); } return forward(); });
 const { output, outputDirectory } = await fixture(); await output.inspect(['export.pdf']); await output.publish('export.pdf', Buffer.from('new')); armed = true;
 await expect(output.finalize()).rejects.toMatchObject({ details: { rolledBack: true } });
 expect(await readFile(join(outputDirectory, 'export.pdf'), 'utf8')).toBe('original');
});
it.each(['before', 'after'])('retains recovery data on bridge loss %s swap', async boundary => {
 let lost = false; interceptPublisherBridge(async (op, forward) => {
  if (lost) throw new DesignCanvasError('FILESYSTEM_BRIDGE_LOST', 'lost');
  if (op.op === 'swap') { if (boundary === 'after') await forward(); lost = true; throw new DesignCanvasError('FILESYSTEM_BRIDGE_LOST', 'lost'); }
  return forward();
 });
 const { output, outputDirectory } = await fixture(); await output.inspect(['export.pdf']);
 await expect(output.publish('export.pdf', Buffer.from('new'))).rejects.toMatchObject({ code: 'ROLLBACK_FAILED', details: { rolledBack: false } });
 await output.close(); const names = await readdir(outputDirectory), stage = names.find(name => name.startsWith('.export-'))!;
 const backup = await readFile(join(outputDirectory, stage, (await readdir(join(outputDirectory, stage)))[0]!), 'utf8');
 expect(await readFile(join(outputDirectory, 'export.pdf'), 'utf8')).toBe(boundary === 'after' ? 'new' : 'original'); expect(backup).toBe(boundary === 'after' ? 'original' : 'new');
});
it('preserves an unexpected displaced backup and the held original on post-swap uncertainty', async () => {
 let outputDirectory = '', root = '';
 interceptPublisherBridge(async (op, forward) => {
  const result = await forward();
  if (op.op === 'swap') {
   const stage = (await readdir(outputDirectory)).find(name => name.startsWith('.export-'))!; const backup = join(outputDirectory, stage, String(op.name));
   await rename(backup, join(root, 'held-original')); await writeFile(backup, 'unexpected displaced file');
   return { verified: false };
  }
  return result;
 });
 const f = await fixture(); outputDirectory = f.outputDirectory; root = f.root; await f.output.inspect(['export.pdf']);
 const error = await f.output.publish('export.pdf', Buffer.from('new')).catch(error => error);
 expect(error).toMatchObject({ code: 'ROLLBACK_FAILED', details: { rolledBack: false } }); await f.output.close();
 expect(await readFile(join(root, 'held-original'), 'utf8')).toBe('original');
 const backup = error.details.affectedDestinations.find((path: string) => path.includes('/.export-')); expect(await readFile(backup, 'utf8')).toBe('unexpected displaced file');
});
it('does not delete a backup entry replaced at finalization cleanup', async () => {
 let armed = false, outputDirectory = '', root = '';
 interceptPublisherBridge(async (op, forward) => {
  if (armed && op.op === 'unlink' && String(op.name).startsWith('payload-')) {
   armed = false; const stage = (await readdir(outputDirectory)).find(name => name.startsWith('.export-'))!; const backup = join(outputDirectory, stage, String(op.name));
   await rename(backup, join(root, 'held-original')); await writeFile(backup, 'unrelated');
  }
  return forward();
 });
 const f = await fixture(); outputDirectory = f.outputDirectory; root = f.root; await f.output.inspect(['export.pdf']); await f.output.publish('export.pdf', Buffer.from('new')); armed = true;
 await expect(f.output.finalize()).rejects.toMatchObject({ code: 'CLEANUP_FAILED', details: { committed: true, rolledBack: false } });
 await f.output.close(); expect(await readFile(join(root, 'held-original'), 'utf8')).toBe('original');
 const stage = (await readdir(outputDirectory)).find(name => name.startsWith('.export-'))!; expect(await readFile(join(outputDirectory, stage, (await readdir(join(outputDirectory, stage)))[0]!), 'utf8')).toBe('unrelated');
});
it('preserves user edits racing the native rollback request', async () => {
 let swaps = 0, path = '';
 interceptPublisherBridge(async (op, forward) => { if (op.op === 'swap' && ++swaps === 2) await writeFile(path, 'user edits'); return forward(); });
 const f = await fixture(); path = join(f.outputDirectory, 'export.pdf'); await f.output.inspect(['export.pdf']); await f.output.publish('export.pdf', Buffer.from('new'));
 expect(await f.output.abort(new DesignCanvasError('TEST', 'abort'))).toMatchObject({ code: 'ROLLBACK_FAILED', details: { rolledBack: false } });
 expect(await readFile(path, 'utf8')).toBe('user edits');
});
it('preserves an unknown staging entry in replacement mode', async () => {
 const f = await fixture(); await f.output.inspect(['export.pdf']); const pending = await f.output.prepare('export.pdf', Buffer.from('new'));
 const stage = (await readdir(f.outputDirectory)).find(name => name.startsWith('.export-'))!; const source = join(f.outputDirectory, stage, (await readdir(join(f.outputDirectory, stage)))[0]!);
 await unlink(source); await writeFile(source, 'unrelated');
 await expect(pending.commit()).rejects.toMatchObject({ code: 'ROLLBACK_FAILED', details: { rolledBack: false } }); await f.output.close();
 expect(await readFile(source, 'utf8')).toBe('unrelated'); expect(await readFile(join(f.outputDirectory, 'export.pdf'), 'utf8')).toBe('original');
});
it('binds rollback to the published new inode stamp instead of accepting a fresh edited stamp', async () => {
 let newFd: unknown, armed = false, path = '';
 interceptPublisherBridge(async (op, forward) => {
  if (op.op === 'swap') newFd = op.sourceFd;
  if (armed && op.op === 'snapshot' && op.fd === newFd) { armed = false; await writeFile(path, 'new'); }
  return forward();
 });
 const f = await fixture(); path = join(f.outputDirectory, 'export.pdf'); await f.output.inspect(['export.pdf']); await f.output.publish('export.pdf', Buffer.from('new')); armed = true;
 expect(await f.output.abort(new DesignCanvasError('TEST', 'abort'))).toMatchObject({ code: 'ROLLBACK_FAILED', details: { rolledBack: false } });
 expect(await readFile(path, 'utf8')).toBe('new');
});
it('rejects unsafe parent permissions acquired while gathering native swap guards', async () => {
 let outputFd: unknown, outputDirectory = '', armed = false;
 interceptPublisherBridge(async (op, forward) => {
  if (op.op === 'mkdir' && String(op.name).startsWith('.export-')) { outputFd = op.fd; armed = true; }
  if (armed && op.op === 'snapshot' && op.fd === outputFd) { armed = false; await chmod(outputDirectory, 0o777); }
  return forward();
 });
 const f = await fixture(); outputDirectory = f.outputDirectory; await f.output.inspect(['export.pdf']);
 await expect(f.output.publish('export.pdf', Buffer.from('new'))).rejects.toBeDefined();
 expect(await readFile(join(outputDirectory, 'export.pdf'), 'utf8')).toBe('original');
});
it('restores the original if the first directory sync fails after a successful swap', async () => {
 let swapped = false, failed = false;
 interceptPublisherBridge(async (op, forward) => {
  if (op.op === 'sync' && swapped && !failed) { failed = true; throw new BridgeError(5); }
  const result = await forward(); if (op.op === 'swap') swapped = true; return result;
 });
 const f = await fixture(); await f.output.inspect(['export.pdf']);
 await expect(f.output.publish('export.pdf', Buffer.from('new'))).rejects.toMatchObject({ details: { rolledBack: true } });
 expect(await readFile(join(f.outputDirectory, 'export.pdf'), 'utf8')).toBe('original');
});
it('preserves an unrelated entry racing rollback of a create-only replacement output', async () => {
 let path = '', root = '', armed = false;
 interceptPublisherBridge(async (op, forward) => {
  if (armed && op.op === 'unlink' && op.name === 'new.pdf') { armed = false; await rename(path, join(root, 'our-new')); await writeFile(path, 'unrelated'); }
  return forward();
 });
 const f = await fixture(); root = f.root; path = join(f.outputDirectory, 'new.pdf'); await f.output.inspect(['new.pdf']); await f.output.publish('new.pdf', Buffer.from('new')); armed = true;
 expect(await f.output.abort(new DesignCanvasError('TEST', 'abort'))).toMatchObject({ code: 'ROLLBACK_FAILED', details: { rolledBack: false } });
 expect(await readFile(path, 'utf8')).toBe('unrelated'); expect(await readFile(join(root, 'our-new'), 'utf8')).toBe('new');
});
it.each(['export.pdf', 'new.pdf'])('rejects a prepared %s commit after terminal finalization and cleans pending bytes on close', async name => {
 const f = await fixture(); await f.output.inspect([name]); const pending = await f.output.prepare(name, Buffer.from('new'));
 await f.output.finalize(); await f.output.finalize();
 await expect(pending.commit()).rejects.toMatchObject({ code: 'PUBLISHER_FINALIZED' });
 expect(await readFile(join(f.outputDirectory, 'export.pdf'), 'utf8')).toBe('original');
 if (name === 'new.pdf') await expect(readFile(join(f.outputDirectory, name))).rejects.toMatchObject({ code: 'ENOENT' });
 await f.output.close(); expect(await readdir(f.outputDirectory)).toEqual(['export.pdf']);
});
it('rejects a prepared commit after finalization reports cleanup uncertainty', async () => {
 let armed = false;
 interceptPublisherBridge(async (op, forward) => { if (armed && op.op === 'unlink' && String(op.name).startsWith('payload-')) throw new BridgeError(13); return forward(); });
 const f = await fixture(); await f.output.inspect(['export.pdf', 'new.pdf']); await f.output.publish('export.pdf', Buffer.from('new'));
 const pending = await f.output.prepare('new.pdf', Buffer.from('pending')); armed = true;
 await expect(f.output.finalize()).rejects.toMatchObject({ code: 'CLEANUP_FAILED' });
 await expect(pending.commit()).rejects.toMatchObject({ code: 'PUBLISHER_FINALIZED' });
 await expect(readFile(join(f.outputDirectory, 'new.pdf'))).rejects.toMatchObject({ code: 'ENOENT' });
 armed = false; await f.output.close(); expect(await readFile(join(f.outputDirectory, 'export.pdf'), 'utf8')).toBe('new');
 const stages = (await readdir(f.outputDirectory)).filter(name => name.startsWith('.export-')); expect(stages).toHaveLength(1);
 expect(await readFile(join(f.outputDirectory, stages[0]!, (await readdir(join(f.outputDirectory, stages[0]!)))[0]!), 'utf8')).toBe('original');
});
it.each(['content', 'same-content', 'mode', 'acl'])('preserves a newly created output with %s changed before rollback', async kind => {
 const f = await fixture(); const path = join(f.outputDirectory, 'new.pdf'); await f.output.inspect(['new.pdf']); await f.output.publish('new.pdf', Buffer.from('new'));
 if (kind === 'content') await writeFile(path, 'user edits');
 if (kind === 'same-content') await writeFile(path, 'new');
 if (kind === 'mode') await chmod(path, 0o644);
 if (kind === 'acl') await promisify(execFile)('/bin/chmod', ['+a', 'everyone allow read', path]);
 expect(await f.output.abort(new DesignCanvasError('TEST', 'abort'))).toMatchObject({ code: 'ROLLBACK_FAILED', details: { rolledBack: false, affectedDestinations: [path] } });
 await f.output.close(); expect(await readFile(path, 'utf8')).toBe(kind === 'content' ? 'user edits' : 'new');
});
it('removes an unchanged create-only output using its completed publication authority', async () => {
 const f = await fixture(); await f.output.inspect(['new.pdf']); await f.output.publish('new.pdf', Buffer.from('new')); await f.output.finish();
 expect(await f.output.abort(new DesignCanvasError('TEST', 'abort'))).toMatchObject({ code: 'TEST', details: { rolledBack: true, affectedDestinations: [] } });
 expect(await readdir(f.outputDirectory)).toEqual(['export.pdf']);
});
it('preserves edits during the create-only stage unlink transition', async () => {
 let path = '', armed = false;
 interceptPublisherBridge(async (op, forward) => {
  const result = await forward();
  if (armed && op.op === 'unlink' && String(op.name).startsWith('payload-')) { armed = false; await writeFile(path, 'user edits'); }
  return result;
 });
 const f = await fixture(); path = join(f.outputDirectory, 'new.pdf'); await f.output.inspect(['new.pdf']); armed = true;
 await expect(f.output.publish('new.pdf', Buffer.from('new'))).rejects.toMatchObject({ code: 'ROLLBACK_FAILED', details: { rolledBack: false, affectedDestinations: [path] } });
 await f.output.close(); expect(await readFile(path, 'utf8')).toBe('user edits');
});
