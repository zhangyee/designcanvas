import { randomUUID } from 'node:crypto';
import type { ProjectContext } from './project.js';
import type { DesignScope, SnapshotV1 } from './schema.js';
import { readTask } from './tasks.js';
import { applyTransaction } from './transactions.js';
import type { CommitResult } from './transactions.js';

export async function listSnapshots(project: ProjectContext, taskId: string): Promise<SnapshotV1[]> {
  return (await readTask(project, taskId)).snapshots;
}
export async function createSnapshot(project: ProjectContext, taskId: string, name: string, baseTaskRevision: number, designScope?: DesignScope, briefReviewId?: string): Promise<SnapshotV1> {
  const snapshotId = randomUUID();
  let committed: SnapshotV1 | undefined;
  await applyTransaction(project, {
    schemaVersion: 1, taskId, baseTaskRevision, operations: [{ type: 'snapshot.create', snapshotId, name, designScope, briefReviewId }],
  }, { captureCommittedManifest: manifest => { committed = manifest.snapshots.find(snapshot => snapshot.id === snapshotId); } });
  return committed!;
}
export async function restoreSnapshot(project: ProjectContext, taskId: string, snapshotId: string, baseTaskRevision: number): Promise<CommitResult> {
  return applyTransaction(project, { schemaVersion: 1, taskId, baseTaskRevision, operations: [{ type: 'snapshot.restore', snapshotId }] });
}
