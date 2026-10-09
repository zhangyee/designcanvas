import { subscribeCommits } from '@designcanvas/core';
import type { ProjectContext, CommittedRevision } from '@designcanvas/core';
export class Events {
  private readonly listeners = new Set<(event: CommittedRevision) => void>();
  readonly dispose: () => void;
  constructor(project: ProjectContext) { this.dispose = subscribeCommits(project, event => { for (const listener of this.listeners) listener(event); }); }
  subscribe(listener: (event: CommittedRevision) => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
}
