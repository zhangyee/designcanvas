import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

const run = promisify(execFile);
it.skipIf(process.platform !== 'darwin')('stages a genuinely universal, ad-hoc-signed macOS 14 exporter', async () => {
  const helper = resolve('packages/cli/.native/designcanvas-exporter');
  expect((await run('lipo', ['-archs', helper])).stdout.trim().split(/\s+/).sort()).toEqual(['arm64', 'x86_64']);
  await run('codesign', ['--verify', '--strict', helper]);
  expect((await run('codesign', ['-d', '--verbose=4', helper])).stderr).toContain('Signature=adhoc');
  for (const architecture of ['arm64', 'x86_64']) {
    expect((await run('otool', ['-arch', architecture, '-l', helper])).stdout).toMatch(/minos 14\.0/);
  }
});
