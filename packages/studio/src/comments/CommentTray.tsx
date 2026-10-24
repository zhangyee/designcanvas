import { Icon } from '../canvas/Icons.js';
import { useState } from 'react';
import type { CommentV1 } from '@designcanvas/core';
export function CommentTray({ comments, staleIds, revision, onResolve, onDelete, onCopy, onEdit, busy, onClose }: {
  onClose: () => void;
  comments: CommentV1[]; staleIds: string[]; revision: number; busy: boolean;
  onResolve: (id: string, baseRevision: number, status: 'open' | 'resolved') => void;
  onDelete: (id: string, baseRevision: number) => void; onCopy: (comment: CommentV1) => void;
  onEdit: (id: string, body: string, baseRevision: number) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<{ id: string; body: string; revision: number }>();
  const invalid = !!draft && draft.revision !== revision;
  return <aside className="comment-tray" aria-label="Comments tray" data-dc-comment-chrome="">
    <header className="comment-tray-header"><h2>Comments <span>{comments.filter(comment => comment.status === 'open').length} open</span></h2><button aria-label="Close comments" title="Close comments" onClick={onClose}><Icon name="close" /></button></header>
    {!comments.length && <p>Click an element or blank artboard, or drag a region to comment.</p>}
    {comments.map(comment => <article key={comment.id} data-comment-id={comment.id} className="comment-item">
      <div className="comment-meta"><span>{comment.status === 'resolved' ? 'Resolved' : 'Open'}</span>{staleIds.includes(comment.id) && <strong>Stale anchor</strong>}</div>
      {draft?.id === comment.id ? <form onSubmit={event => { event.preventDefault(); if (!invalid) void onEdit(draft.id, draft.body, draft.revision).then(saved => { if (saved) setDraft(undefined); }); }}>
        <textarea aria-label="Edit comment body" maxLength={4096} value={draft.body} onChange={event => setDraft({ ...draft, body: event.target.value })} />
        {invalid && <p role="alert">Comments changed. Cancel this draft and reopen the current comment.</p>}
        <button disabled={busy || invalid || !draft.body.trim()} type="submit">Save edited comment</button><button type="button" onClick={() => setDraft(undefined)}>Cancel edit</button>
      </form> : <><p className="comment-body">{comment.body}</p><div className="comment-actions">
        <button disabled={busy || !!draft} onClick={() => setDraft({ id: comment.id, body: comment.body, revision })} aria-label="Edit comment">Edit</button>
        <button disabled={busy} onClick={() => onResolve(comment.id, revision, comment.status === 'open' ? 'resolved' : 'open')} aria-label={comment.status === 'open' ? 'Resolve comment' : 'Reopen comment'}>{comment.status === 'open' ? 'Resolve' : 'Reopen'}</button>
        <button disabled={busy} onClick={() => onDelete(comment.id, revision)} aria-label="Delete comment">Delete</button>
        <button onClick={() => onCopy(comment)} aria-label="Copy comment prompt">Copy prompt</button>
      </div></>}
    </article>)}
    {draft && !comments.some(comment => comment.id === draft.id) && <div role="alert">Comments changed. This comment was deleted.<button onClick={() => setDraft(undefined)}>Cancel edit</button></div>}
  </aside>;
}
