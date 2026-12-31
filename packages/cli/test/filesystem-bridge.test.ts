import { spawn } from 'node:child_process';
import { runInNewContext } from 'node:vm';
import { beforeAll, expect, it, vi } from 'vitest';
import { filesystemBridge } from '../src/export/filesystem-bridge.js';

vi.mock('node:child_process', { spy: true });

let script: string;
beforeAll(async () => {
  const bridge = filesystemBridge();
  await bridge.close();
  const args = vi.mocked(spawn).mock.calls.find(([command]) => command === '/usr/bin/osascript')?.[1];
  if (!Array.isArray(args) || !args[3]) throw new Error('Missing filesystem bridge script');
  script = args[3];
});

function readAcl(errors: number[]) {
  const get = vi.fn(() => null);
  const read = () => runInNewContext(script + '\nacl(17, false)', {
    ObjC: { import() {}, bindFunction() {} },
    Ref: { equals: Object.is },
    $: { acl_get_fd_np: get, __error: () => [errors.shift() ?? 5] },
  }, { timeout: 1000 });
  return { read, get };
}

it('confirms a transient EPERM on the same descriptor before accepting a missing ACL', () => {
  const { read, get } = readAcl([1, 2]);
  expect(read()).toEqual([]);
  expect(get.mock.calls).toEqual([[17, 0x100], [17, 0x100]]);
});

it.each([[1, 1], [1, 5], [5]] as const)('rejects an unverified ACL (case %#)', (...errors) => {
  const { read, get } = readAcl([...errors]);
  expect(read).toThrow(expect.objectContaining({ errno: errors.at(-1) }));
  expect(get).toHaveBeenCalledTimes(errors.length);
});
