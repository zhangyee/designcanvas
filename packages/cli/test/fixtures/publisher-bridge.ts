import { vi } from 'vitest';
import * as bridgeModule from '../../src/export/filesystem-bridge.js';

type Operation = Record<string, unknown>;
type Forward = () => Promise<unknown>;
/** A test-only protocol barrier around the actual persistent JXA subprocess.
 * Every normal operation is forwarded; tests may hold a returned identity or
 * inject one explicit transport/syscall failure while retaining real files/fds. */
export function interceptPublisherBridge(intercept: (operation: Operation, forward: Forward) => Promise<unknown>) {
  const original = bridgeModule.filesystemBridge;
  return vi.spyOn(bridgeModule, 'filesystemBridge').mockImplementation(() => {
    const real = original();
    return {
      close: () => real.close(),
      request<T>(operation: Operation): Promise<T> { return intercept(operation, () => real.request(operation)) as Promise<T>; },
    };
  });
}
