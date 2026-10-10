import { readTaskView } from '@designcanvas/core';
import type { ProjectContext } from '@designcanvas/core';
import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { Events } from '../events.js';
import { RevisionSubscription } from '../events.js';
import type { Session } from '../auth.js';
export function eventStream(c: Context, project: ProjectContext, session: Session, events: Events, activity: () => void): Response {
  return streamSSE(c, async stream => {
    let last = Number(c.req.header('last-event-id') ?? c.req.query('afterRevision') ?? -1);
    if (!Number.isSafeInteger(last) || last < -1) last = -1;
    let wake = () => {};
    const subscription = new RevisionSubscription(events, session.taskId, () => wake(), () => stream.abort());
    stream.onAbort(() => subscription.close());
    const timer = setInterval(() => wake(), 15_000);
    // A deadline must interrupt backpressure; checking only between writes cannot expire a blocked stream.
    const expiry = setTimeout(() => { subscription.close(); stream.abort(); }, Math.max(0, session.expires - Date.now()));
    try {
      // Subscribe before reading the manifest, then discard queued revisions already in it.
      const manifest = await readTaskView(project, session.taskId);
      if (subscription.ended) return;
      if (last !== manifest.taskRevision) await stream.writeSSE({ event: 'manifest', id: String(manifest.taskRevision), data: JSON.stringify(manifest) });
      else await stream.write(': connected\n\n');
      last = manifest.taskRevision;
      while (!subscription.ended) {
        while (!subscription.ended && subscription.pending.length) {
          const event = subscription.pending.shift()!;
          if (event.revision <= last) continue;
          await stream.writeSSE({ event: 'revision', id: String(event.revision), data: JSON.stringify(event) }); last = event.revision;
        }
        if (subscription.ended) break;
        activity();
        await new Promise<void>(resolve => { wake = resolve; });
        if (!subscription.pending.length && !subscription.ended) await stream.write(': heartbeat\n\n');
      }
    } finally { clearInterval(timer); clearTimeout(expiry); subscription.close(); }
  });
}
