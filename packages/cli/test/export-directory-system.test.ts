import { expect, it, vi } from 'vitest';
const invoked = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock('node:child_process', async original => {
  const actual = await original<typeof import('node:child_process')>();
  return { ...actual, spawn: (...args: unknown[]) => { invoked.calls.push(args); return actual.spawn(process.execPath, ['-e', 'process.stdout.write(JSON.stringify({directory:null}))'], { stdio: ['pipe', 'pipe', 'pipe'] }); } };
});
import { chooseExportDirectory } from '../src/export/directory-chooser.js';
it('uses a fixed built-in system helper without a shell or caller-supplied arguments', async () => {
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
  const architecture = Object.getOwnPropertyDescriptor(process, 'arch')!;
  try {
    Object.defineProperty(process, 'platform', { value: 'darwin' }); Object.defineProperty(process, 'arch', { value: 'arm64' });
    expect(await chooseExportDirectory()).toEqual({ directory: null });
    expect(invoked.calls).toHaveLength(1);
    const [executable, args, options] = invoked.calls[0]! as [string, string[], object];
    expect(executable).toBe('/usr/bin/osascript'); expect(args.slice(0, 3)).toEqual(['-l', 'JavaScript', '-e']); expect(args).toHaveLength(4); expect(options).toMatchObject({ shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    Object.defineProperty(process, 'platform', { value: 'linux' });
    await expect(chooseExportDirectory()).rejects.toMatchObject({ code: 'UNSUPPORTED_PLATFORM' }); expect(invoked.calls).toHaveLength(1);
  } finally { Object.defineProperty(process, 'platform', descriptor); Object.defineProperty(process, 'arch', architecture); }
});
