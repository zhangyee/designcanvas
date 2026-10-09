import type { ProjectContext } from './project.js';
export interface CommittedRevision { taskId: string; revision: number; changedArtboards: string[] }
const subscribers = new Map<string, Set<(event: CommittedRevision) => void>>();
export function subscribeCommits(project: ProjectContext, listener: (event: CommittedRevision) => void): () => void {
  let listeners = subscribers.get(project.root);
  if (!listeners) subscribers.set(project.root, listeners = new Set());
  listeners.add(listener);
  return () => { listeners.delete(listener); if (!listeners.size) subscribers.delete(project.root); };
}
/** Notifications cannot roll back a durable commit or make its caller retry. */
export function publishCommit(project: ProjectContext, event: CommittedRevision): void {
  for (const listener of subscribers.get(project.root) ?? []) {
    try { listener(structuredClone(event)); } catch { /* A failed observer recovers through manifest resync. */ }
  }
}
