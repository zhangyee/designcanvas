import { subscribeCommits } from '@designcanvas/core';
import type { ProjectContext, CommittedRevision } from '@designcanvas/core';
export class Events {
  private readonly listeners = new Set<(event: CommittedRevision) => void>();
  readonly dispose: () => void;
  constructor(project: ProjectContext) { this.dispose = subscribeCommits(project, event => { for (const listener of this.listeners) listener(event); }); }
  subscribe(listener: (event: CommittedRevision) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
}

/** Own the retained revisions and listener together so overflow can release both
 * synchronously, even while the stream consumer is suspended in a write. */
export class RevisionSubscription {
  readonly pending: CommittedRevision[] = [];
  ended = false;
  private readonly unsubscribe: () => void;
  constructor(events: Events, taskId: string, private readonly wake: () => void, overflow: () => void) {
    this.unsubscribe = events.subscribe(event => {
      if (this.ended || event.taskId !== taskId) return;
      if (this.pending.length >= 256) {
        this.close();
        overflow();
        return;
      }
      this.pending.push(event); this.wake();
    });
  }
  close(): void {
    if (this.ended) return;
    this.ended = true;
    this.unsubscribe();
    this.pending.length = 0;
    this.wake();
  }
}
