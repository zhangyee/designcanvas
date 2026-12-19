import { useEffect, useState } from 'react';
import type { CommentV1 } from '@designcanvas/core';
import { Icon } from '../canvas/Icons.js';

export function CommentTray({ comments, staleIds, artboardNames, revision, onResolve, onDelete, onCopy, onEdit, busy, onClose }: {
  onClose: () => void;
  comments: CommentV1[];
  staleIds: string[];
  artboardNames: ReadonlyMap<string, string>;
  revision: number;
  busy: boolean;
  onResolve: (id: string, baseRevision: number, status: 'open' | 'resolved') => void;
  onDelete: (id: string, baseRevision: number) => void;
  onCopy: (comments: CommentV1[]) => Promise<string | undefined>;
  onEdit: (id: string, body: string, baseRevision: number) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<{ id: string; body: string; revision: number }>();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [copying, setCopying] = useState(false);
  const [copyResult, setCopyResult] = useState<{ manualText: string | undefined; count: number }>();
  const invalid = !!draft && draft.revision !== revision;
  const openComments = comments.filter(comment => comment.status === 'open');
  const selected = openComments.filter(comment => selectedIds.has(comment.id));
  const allSelected = selected.length > 0 && selected.length === openComments.length;
  const editingSelected = selected.some(comment => comment.id === draft?.id);

  useEffect(() => {
    const openIds = new Set(comments.filter(comment => comment.status === 'open').map(comment => comment.id));
    setSelectedIds(previous => {
      const remaining = new Set([...previous].filter(id => openIds.has(id)));
      return remaining.size === previous.size ? previous : remaining;
    });
  }, [comments]);

  const select = (id: string, checked: boolean) => {
    setCopyResult(undefined);
    setSelectedIds(previous => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const copy = async (items: CommentV1[]) => {
    setCopying(true);
    setCopyResult(undefined);
    try {
      const manualText = await onCopy(items);
      setCopyResult({ manualText, count: items.length });
    } finally { setCopying(false); }
  };

  return <aside className="comment-tray" aria-label="Comments tray" data-dc-comment-chrome="">
    <header className="comment-tray-header">
      <div className="comment-heading"><h2>Comments</h2><span className="comment-count">{openComments.length} open</span></div>
      <button type="button" className="comment-icon-button" aria-label="Close comments" title="Close comments" onClick={onClose}><Icon name="close" /></button>
    </header>
    {openComments.length > 0 && <div className="comment-selection">
      <button type="button" onClick={() => {
        setCopyResult(undefined);
        setSelectedIds(allSelected ? new Set() : new Set(openComments.map(comment => comment.id)));
      }}>{allSelected ? 'Clear selection' : 'Select all'}</button>
    </div>}
    <div className="comment-list">
      {!comments.length && <p className="comment-empty">Click an element or drag over an area to leave a comment.</p>}
      {comments.map((comment, index) => {
        const isOpen = comment.status === 'open';
        const checked = isOpen && selectedIds.has(comment.id);
        const artboard = artboardNames.get(comment.anchor.artboardId) ?? 'Unavailable artboard';
        return <article key={comment.id} data-comment-id={comment.id} data-selected={checked} className="comment-item">
          <header className="comment-item-header">
            {isOpen && <input type="checkbox" aria-label={`Select comment ${index + 1}`} aria-describedby={`comment-body-${comment.id}`} checked={checked} onChange={event => select(comment.id, event.target.checked)} />}
            <span className="comment-artboard" title={artboard}>{artboard}</span>
            {staleIds.includes(comment.id) && <span className="comment-stale" title="The design changed after this comment was saved.">Stale anchor</span>}
          </header>
          {draft?.id === comment.id ? <form onSubmit={event => {
            event.preventDefault();
            if (!invalid) void onEdit(draft.id, draft.body, draft.revision).then(saved => { if (saved) setDraft(undefined); });
          }}>
            <textarea id={`comment-body-${comment.id}`} aria-label="Edit comment body" maxLength={4096} value={draft.body} onChange={event => setDraft({ ...draft, body: event.target.value })} />
            {invalid && <p role="alert">Comments changed. Cancel this draft and reopen the current comment.</p>}
            <div className="comment-form-actions">
              <button type="button" onClick={() => setDraft(undefined)}>Cancel edit</button>
              <button className="comment-primary" disabled={busy || invalid || !draft.body.trim()} type="submit">Save edited comment</button>
            </div>
          </form> : <>
            <p id={`comment-body-${comment.id}`} className="comment-body">{comment.body}</p>
            <div className="comment-item-footer">
              <span className="comment-item-status" data-open={isOpen}>{isOpen ? 'Open' : 'Resolved'}</span>
              <div className="comment-actions">
                <button type="button" className="comment-icon-button" disabled={busy || !!draft} onClick={() => { setCopyResult(undefined); setDraft({ id: comment.id, body: comment.body, revision }); }} aria-label="Edit comment" title="Edit comment"><Icon name="edit" /></button>
                <button type="button" className="comment-icon-button" disabled={busy} onClick={() => onResolve(comment.id, revision, isOpen ? 'resolved' : 'open')} aria-label={isOpen ? 'Resolve comment' : 'Reopen comment'} title={isOpen ? 'Resolve comment' : 'Reopen comment'}><Icon name={isOpen ? 'check' : 'undo'} /></button>
                <button type="button" className="comment-icon-button" disabled={copying} onClick={() => { void copy([comment]); }} aria-label="Copy comment prompt" title="Copy comment prompt"><Icon name="copy" /></button>
                <button type="button" className="comment-icon-button comment-delete" disabled={busy} onClick={() => onDelete(comment.id, revision)} aria-label="Delete comment" title="Delete comment"><Icon name="trash" /></button>
              </div>
            </div>
          </>}
        </article>;
      })}
      {draft && !comments.some(comment => comment.id === draft.id) && <div className="comment-missing-draft" role="alert">Comments changed. This comment was deleted.<button type="button" onClick={() => setDraft(undefined)}>Cancel edit</button></div>}
    </div>
    {(openComments.length > 0 || copyResult) && <footer className="comment-batch">
      {openComments.length > 0 && <div className="comment-batch-row">
        <span>{selected.length ? `${selected.length} selected` : 'Select comments to copy'}</span>
        <button type="button" className="comment-primary" disabled={copying || selected.length === 0 || editingSelected} onClick={() => { void copy(selected); }}><Icon name="copy" />Copy for sending</button>
      </div>}
      {editingSelected && <p className="comment-copy-status">Save or cancel the selected edit before copying.</p>}
      {copyResult?.manualText && <>
        <p className="comment-copy-status" role="alert">Clipboard access is unavailable. Copy the prepared prompt and paste it into the original design conversation.</p>
        <textarea className="comment-copy-fallback" aria-label="Prepared comment prompt" value={copyResult.manualText} readOnly rows={2} onFocus={event => event.currentTarget.select()} />
      </>}
      {copyResult && !copyResult.manualText && <p className="comment-copy-status" role="status">Copied {copyResult.count === 1 ? '1 comment' : `${copyResult.count} comments`}. Paste into the original design conversation to send.</p>}
    </footer>}
  </aside>;
}
