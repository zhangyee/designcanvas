import { setTimeout as delay } from 'node:timers/promises';
import { DesignCanvasError, type ProjectContext } from '@designcanvas/core';
import type { RuntimeDescriptor } from '../../../server/src/index.js';
import { internalRequest } from '../server-client.js';

type Connection = { taskId: string; connectionId: string };

async function waitForStudio(project: ProjectContext, runtime: RuntimeDescriptor, input: Connection, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    const response = await internalRequest(project, '/internal/connect', input, runtime, signal);
    if (response.status === 404) throw new DesignCanvasError('BROWSER_CONNECTION_EXPIRED', 'The Studio connection expired. Open a fresh connection page in this conversation.', { retryable: true });
    if (response.status === 409) throw new DesignCanvasError('BROWSER_CONNECTION_CONFLICT', 'This browser connection already belongs to another task.');
    if (!response.ok) throw new DesignCanvasError('OPEN_FAILED', 'Could not connect the intended browser to Studio');
    const result = await response.json() as { opened?: unknown };
    if (result.opened === true) return;
    if (result.opened !== false) throw new DesignCanvasError('OPEN_FAILED', 'Local service returned an invalid Studio connection response');
    await delay(250, undefined, { signal });
  }
}

export async function connectEmbeddedBrowser(project: ProjectContext, runtime: RuntimeDescriptor, input: Connection): Promise<void> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const error = new DesignCanvasError('OPEN_TIMEOUT', 'The browser did not load the intended Studio task before the timeout.', { retryable: true });
      reject(error);
      controller.abort(error);
    }, 15_000);
  });
  try { await Promise.race([deadline, waitForStudio(project, runtime, input, controller.signal)]); }
  finally { clearTimeout(timer); }
}
