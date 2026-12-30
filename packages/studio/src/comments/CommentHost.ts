import type { CommentAnchorState, CommentAnchorV1, CommentV1 } from '@designcanvas/core';
export interface CommentSnapshot { revision: number; comments: CommentV1[]; staleIds: string[]; taskRevision: number; anchorStates: Record<string, CommentAnchorState> }
export interface CommentHost {
  snapshot(): CommentSnapshot;
  onChange(listener: () => void): () => void;
  list(taskId: string): Promise<CommentSnapshot>;
  create(taskId: string, input: { baseRevision: number; anchor: CommentAnchorV1; body: string }): Promise<{ revision: number; comment: CommentV1 }>;
  update(taskId: string, input: { baseRevision: number; commentId: string; body?: string; status?: 'open' | 'resolved'; resolvedBy?: 'user' | 'agent' }): Promise<{ revision: number; comment: CommentV1 }>;
  remove(taskId: string, input: { baseRevision: number; commentId: string }): Promise<{ revision: number }>;
}
