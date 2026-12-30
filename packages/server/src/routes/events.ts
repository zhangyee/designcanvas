import type { Drawings } from '../drawing.js';
import { readTaskView } from '@designcanvas/core';
import type { ProjectContext } from '@designcanvas/core';
import type { Context } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { Events } from '../events.js';
import { RevisionSubscription } from '../events.js';
import type { Session } from '../auth.js';
export function eventStream(c: Context, project: ProjectContext, session: Session, events: Events, activity: () => void, drawings?: Drawings): Response {
  return streamSSE(c, async stream => {
    let last = Number(c.req.header('last-event-id') ?? c.req.query('afterRevision') ?? -1);
    if (!Number.isSafeInteger(last) || last < -1) last = -1;
    let wake = () => {};
    const subscription = new RevisionSubscription(events, session.taskId, () => wake(), () => stream.abort());
    let cursor: { drawingId: string; count: number } | undefined;
    let dirty = true;
    const pending = new Map(drawings?.recent(session.taskId).map(item => [item.artboardId, item]));
    const detach = drawings?.subscribe((task, result) => {
      if (task === session.taskId && result) pending.set(result.artboardId, result);
      if (task === session.taskId) { dirty = true; wake(); }
    });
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
        if (dirty && drawings) {
          dirty = false;
          for (const receipt of pending.values()) {
            pending.delete(receipt.artboardId);
            if (receipt.drawingId === cursor?.drawingId) cursor = undefined;
            await stream.writeSSE({ event: 'drawing-committed', data: JSON.stringify(receipt) });
          }
          const delta = drawings.snapshot(session.taskId, cursor);
          if (!delta && !cursor) continue;
          cursor = delta ? { drawingId: delta.drawingId, count: delta.offset + delta.parts.length } : undefined;
          await stream.writeSSE({ event: 'drawing', data: JSON.stringify(delta) });
          continue;
        }
        activity();
        await new Promise<void>(resolve => { wake = resolve; });
        if (!subscription.pending.length && !subscription.ended) await stream.write(': heartbeat\n\n');
      }
    } finally { detach?.(); clearInterval(timer); clearTimeout(expiry); subscription.close(); }
  });
}
