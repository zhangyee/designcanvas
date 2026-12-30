import { useEffect, useState } from 'react';
import type { CommentAnchorState, CommentV1 } from '@designcanvas/core';
import { Icon } from '../canvas/Icons.js';

const warnings = {
  changed: ['Target changed', 'The element changed. Check its current content before applying this comment.'],
  missing: ['Target missing', 'The original element, artboard or region is no longer available.'],
  unverified: ['Check target', 'The original target could not be verified against the current design.'],
};

export function CommentTray({ resetHistory, comments, anchorStates, artboardNames, revision, onResolve, onDelete, onCopy, onEdit, busy, onClose }: {
  resetHistory: boolean;
  onClose: () => void;
  comments: CommentV1[];
  anchorStates: Record<string, CommentAnchorState>;
  artboardNames: ReadonlyMap<string, string>;
  revision: number;
  busy: boolean;
  onResolve: (id: string, baseRevision: number, status: 'open' | 'resolved') => void;
  onDelete: (id: string, baseRevision: number) => void;
  onCopy: (comments: CommentV1[], note: string) => Promise<string | undefined>;
  onEdit: (id: string, body: string, baseRevision: number) => Promise<boolean>;
}) {
  const [draft, setDraft] = useState<{ id: string; body: string; revision: number }>();
  const [historyOpen, setHistoryOpen] = useState(false);
  const [choices, setChoices] = useState(() => new Map<string, boolean>());
  const [note, setNote] = useState('');
  const [copying, setCopying] = useState(false);
  const [copyResult, setCopyResult] = useState<{ manualText: string | undefined; count: number }>();
  const invalid = !!draft && draft.revision !== revision;
  const openComments = comments.filter(comment => comment.status === 'open');
  const resolvedComments = comments.filter(comment => comment.status === 'resolved');
  const editingHistory = resolvedComments.some(comment => comment.id === draft?.id);
  const expanded = historyOpen || editingHistory;

  useEffect(() => {
    if (resetHistory || !resolvedComments.length) setHistoryOpen(false);
  }, [resetHistory, resolvedComments.length]);

  const included = (comment: CommentV1) => choices.get(comment.id) ?? (anchorStates[comment.id] === 'current' || anchorStates[comment.id] === 'changed');
  const selected = openComments.filter(included);
  const allSelected = selected.length > 0 && selected.length === openComments.length;
  const editingSelected = selected.some(comment => comment.id === draft?.id);

  useEffect(() => {
    const openIds = new Set(comments.filter(comment => comment.status === 'open').map(comment => comment.id));
    setChoices(previous => {
      const remaining = new Map([...previous].filter(([id]) => openIds.has(id)));
      return remaining.size === previous.size ? previous : remaining;
    });
    if (!openIds.size) setNote('');
    setCopyResult(undefined);
  }, [comments, anchorStates]);

  const copy = async () => {
    setCopying(true);
    setCopyResult(undefined);
    try {
      const manualText = await onCopy(selected, note.trim());
      setCopyResult({ manualText, count: selected.length });
    } finally { setCopying(false); }
  };

  function renderComment(comment: CommentV1, index: number) {
    const isOpen = comment.status === 'open';
    const state = anchorStates[comment.id] ?? 'unverified';
    const warning = !isOpen || state === 'current' ? undefined : warnings[state];
    const checked = isOpen && included(comment);
    const artboard = artboardNames.get(comment.anchor.artboardId) ?? 'Unavailable artboard';
    return <article key={comment.id} data-comment-id={comment.id} data-selected={checked} className="comment-item">
      <header className="comment-item-header">
        {isOpen && <input type="checkbox" aria-label={`Select comment ${index + 1}`} aria-describedby={`comment-body-${comment.id}`} checked={checked} disabled={copying} onChange={event => {
          setCopyResult(undefined);
          setChoices(new Map(choices).set(comment.id, event.target.checked));
        }} />}
        <span className="comment-artboard" title={artboard}>{artboard}</span>
        {warning && <span className="comment-stale" title={warning[1]}>{warning[0]}</span>}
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
            <button type="button" className="comment-resolve" disabled={busy || copying} onClick={() => onResolve(comment.id, revision, isOpen ? 'resolved' : 'open')} aria-label={isOpen ? 'Resolve comment' : 'Reopen comment'} title={isOpen ? 'Resolve comment' : 'Reopen comment'}>{isOpen ? 'Resolve' : 'Reopen'}</button>
            <button type="button" className="comment-icon-button comment-delete" disabled={busy} onClick={() => onDelete(comment.id, revision)} aria-label="Delete comment" title="Delete comment"><Icon name="trash" /></button>
          </div>
        </div>
      </>}
    </article>;
  }

  return <aside className="comment-tray" aria-label="Comments tray" data-dc-comment-chrome="">
    <header className="comment-tray-header">
      <div className="comment-heading"><h2>Comments</h2><span className="comment-count">{openComments.length} open</span></div>
      <button type="button" className="comment-icon-button" aria-label="Close comments" title="Close comments" onClick={onClose}><Icon name="close" /></button>
    </header>
    {openComments.length > 0 && <div className="comment-selection">
      <span>{selected.length} of {openComments.length} selected</span>
      <button type="button" disabled={copying} onClick={() => {
        setCopyResult(undefined);
        setChoices(new Map(openComments.map(comment => [comment.id, !allSelected])));
      }}>{allSelected ? 'Clear selection' : 'Select all'}</button>
    </div>}
    <div className="comment-list">
      {!openComments.length && !expanded && <p className="comment-empty">Click an element or drag over an area to leave a comment.</p>}
      {openComments.map(renderComment)}
      {resolvedComments.length > 0 && <>
        <button type="button" className="comment-history-toggle" aria-expanded={expanded} disabled={editingHistory} onClick={() => setHistoryOpen(!historyOpen)}>
          <Icon name="down" />Resolved ({resolvedComments.length})
        </button>
        {expanded && resolvedComments.map(renderComment)}
      </>}
      {draft && !comments.some(comment => comment.id === draft.id) && <div className="comment-missing-draft" role="alert">Comments changed. This comment was deleted.<button type="button" onClick={() => setDraft(undefined)}>Cancel edit</button></div>}
    </div>
    {(openComments.length > 0 || copyResult) && <footer className="comment-batch">
      {openComments.length > 0 && <>
        <textarea className="comment-batch-note" aria-label="Batch note" rows={2} maxLength={4096} placeholder="Batch note (optional)" value={note} disabled={copying} onChange={event => {
          setNote(event.target.value);
          setCopyResult(undefined);
        }} />
        <div className="comment-batch-row">
          <button type="button" className="comment-primary" disabled={busy || copying || selected.length === 0 || editingSelected} onClick={() => { void copy(); }}><Icon name="copy" />Copy for sending</button>
        </div>
      </>}
      {editingSelected && <p className="comment-copy-status">Save or cancel the selected edit before copying.</p>}
      {copyResult?.manualText && <>
        <p className="comment-copy-status" role="alert">Clipboard access is unavailable. Copy the text below.</p>
        <textarea className="comment-copy-fallback" aria-label="Prepared comment prompt" value={copyResult.manualText} readOnly rows={2} onFocus={event => event.currentTarget.select()} />
      </>}
      {copyResult && !copyResult.manualText && <p className="comment-copy-status" role="status">Copied {copyResult.count === 1 ? '1 comment' : `${copyResult.count} comments`}. Paste into your agent chat to send.</p>}
    </footer>}
  </aside>;
}
