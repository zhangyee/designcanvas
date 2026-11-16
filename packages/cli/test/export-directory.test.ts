import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { expect, it } from 'vitest';
import { runDirectoryChooser } from '../src/export/directory-chooser.js';
function fixture(source: string) { let child: ChildProcessWithoutNullStreams; return { start: () => child = spawn(process.execPath, ['-e', source], { stdio: ['pipe', 'pipe', 'pipe'] }), child: () => child! }; }
it('accepts a bounded Unicode absolute directory and cancellation from a controlled native process', async () => {
  for (const directory of ['/tmp/设计 café', null]) {
    const f = fixture(`process.stdout.write(${JSON.stringify(JSON.stringify({ directory }))})`);
    expect(await runDirectoryChooser(f.start)).toEqual({ directory }); expect(f.child().exitCode).toBe(0);
  }
});
for (const output of ['bad json', '{"directory":"relative"}', '{"directory":"/tmp","extra":true}', '{"directory":42}', 'x'.repeat(17000)]) it(`rejects malformed or oversized chooser output (${output.length} bytes) without leaking it`, async () => {
  const f = fixture(`process.stdout.write(${JSON.stringify(output)});`);
  await expect(runDirectoryChooser(f.start)).rejects.toMatchObject({ code: 'DIRECTORY_CHOOSER_FAILED', message: 'The system folder chooser could not complete. Choose a folder again.' });
  expect(f.child().exitCode !== null || f.child().signalCode !== null).toBe(true);
});
it('handles spawn and nonzero exit failures generically', async () => {
  await expect(runDirectoryChooser(() => spawn('/does-not-exist', [], { stdio: ['pipe', 'pipe', 'pipe'] }))).rejects.toMatchObject({ code: 'DIRECTORY_CHOOSER_FAILED' });
  const f = fixture('process.stderr.write("private path"); process.exit(1)');
  await expect(runDirectoryChooser(f.start)).rejects.toMatchObject({ code: 'DIRECTORY_CHOOSER_FAILED' });
});
it('kills its owned child on abort and deadline and never spawns after pre-abort', async () => {
  const aborted = new AbortController(); aborted.abort(); let started = false;
  await expect(runDirectoryChooser(() => { started = true; throw Error(); }, aborted.signal)).rejects.toMatchObject({ code: 'DIRECTORY_CHOOSER_ABORTED' }); expect(started).toBe(false);
  const a = fixture('setInterval(() => {}, 1000)'); const controller = new AbortController();
  const pending = runDirectoryChooser(a.start, controller.signal); controller.abort();
  await expect(pending).rejects.toMatchObject({ code: 'DIRECTORY_CHOOSER_ABORTED' }); expect(a.child().signalCode).toBe('SIGKILL');
  const b = fixture('setInterval(() => {}, 1000)');
  await expect(runDirectoryChooser(b.start, undefined, 20)).rejects.toMatchObject({ code: 'DIRECTORY_CHOOSER_TIMEOUT' }); expect(b.child().signalCode).toBe('SIGKILL');
});
