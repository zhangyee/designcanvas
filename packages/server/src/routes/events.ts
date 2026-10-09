import { readTask } from '@designcanvas/core';
import type { ProjectContext, CommittedRevision } from '@designcanvas/core';
import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { Events } from '../events.js';
import type { Session } from '../auth.js';
export function eventStream(c: Context, project: ProjectContext, session: Session, events: Events, activity: () => void): Response {
  return streamSSE(c, async stream => {
    let last = Number(c.req.header('last-event-id') ?? c.req.query('afterRevision') ?? -1);
    if (!Number.isSafeInteger(last) || last < -1) last = -1;
    let pending: CommittedRevision[] = []; let wake = () => {}; let ended = false;
    const unsubscribe = events.subscribe(event => {
      if (event.taskId !== session.taskId) return;
      pending.push(event); if (pending.length > 256) { ended = true; } wake();
    });
    stream.onAbort(() => { ended = true; wake(); });
    const timer = setInterval(() => wake(), 15_000);
    try {
      // Subscribe before reading the manifest, then discard queued revisions already in it.
      const manifest = await readTask(project, session.taskId);
      if (last !== manifest.taskRevision) await stream.writeSSE({ event: 'manifest', id: String(manifest.taskRevision), data: JSON.stringify(manifest) });
      else await stream.write(': connected\n\n');
      last = manifest.taskRevision;
      while (!ended && Date.now() < session.expires) {
        for (const event of pending) if (event.revision > last) {
          await stream.writeSSE({ event: 'revision', id: String(event.revision), data: JSON.stringify(event) }); last = event.revision;
        }
        pending = []; activity();
        await new Promise<void>(resolve => { wake = resolve; });
        if (!pending.length && !ended) await stream.write(': heartbeat\n\n');
      }
    } finally { clearInterval(timer); unsubscribe(); }
  });
}
