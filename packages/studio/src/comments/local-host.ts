import type { StudioClient } from '../api/client.js';
import type { CommentHost, CommentSnapshot } from './CommentHost.js';
export function createLocalCommentHost(client: StudioClient): CommentHost {
  let task: string | undefined; let value: CommentSnapshot = { revision: 0, comments: [], staleIds: [], taskRevision: 0, anchorStates: {} };
  const listeners = new Set<() => void>(); let reads = Promise.resolve();
  const bind = (taskId: string) => { if (task && task !== taskId) throw new Error('COMMENT_TASK_MISMATCH'); task = taskId; };
  const list = async (taskId: string) => {
    bind(taskId);
    // Serialize reads so a slow old poll cannot replace a newer mutation refresh.
    const read = reads.then(async () => {
      const next = await client.command<CommentSnapshot>('comments list', { schemaVersion: 1, taskId });
      if (JSON.stringify(next) !== JSON.stringify(value)) { value = next; for (const listener of listeners) listener(); }
      return value;
    }); reads = read.then(() => {}, () => {}); return read;
  };
  const mutate = async <T>(taskId: string, name: string, input: Record<string, unknown>): Promise<T> => {
    bind(taskId);
    try { const result = await client.command<T>(name, { schemaVersion: 1, taskId, ...input }); await list(taskId); return result; }
    catch (error) { await list(taskId).catch(() => {}); throw error; }
  };
  return { snapshot: () => value, onChange(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; }, list,
    create: (taskId, input) => mutate(taskId, 'comments create', input),
    update: (taskId, input) => mutate(taskId, 'comments update', input),
    remove: (taskId, input) => mutate(taskId, 'comments remove', input),
  };
}
