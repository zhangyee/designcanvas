import { createContext, useEffect, useState, useSyncExternalStore } from 'react';
import type { CSSProperties } from 'react';
import type { CommentAnchorV1, CommentV1 } from '@designcanvas/core';
import type { CommentHost } from './CommentHost.js';
import type { CommentTargetContext } from './attach-comment-targets.js';
import { CommentTray } from './CommentTray.js';
import { renderedFrame } from '../annotations/rendered-frame.js';
import type { Region } from '../annotations/hit-test.js';
import { visibleFrameRect } from '../annotations/hit-test.js';
import { Icon } from '../canvas/Icons.js';
export const CommentTargets = createContext<(CommentTargetContext & { onAnchor: (anchor: CommentAnchorV1) => void }) | undefined>(undefined);
export function CommentMode({ enabled, host, taskId, onClose, context, anchor, baseRevision, hover, notice, onClearAnchor }: {
  enabled: boolean; host: CommentHost; taskId: string; onClose: () => void;
  context: CommentTargetContext; baseRevision: number; hover: Region | undefined; notice: string; anchor: CommentAnchorV1 | undefined; onClearAnchor: () => void;
}) {
  const snapshot = useSyncExternalStore(host.onChange, host.snapshot); const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [markers, setMarkers] = useState<{ id: string; x: number; y: number; number: number }[]>([]);
  useEffect(() => { if (anchor) { setBody(''); setError(''); } }, [anchor, host]);
  // Poll independently of canonical SSE; a design-only change also recomputes staleness.
  const state = context.state();
  const revision = state.manifest?.taskRevision;
  const artboardNames = new Map(state.manifest?.variants.flatMap(variant => variant.artboards.map(board => [board.id, board.name] as const)));
  useEffect(() => {
    let disposed = false; let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try { await host.list(taskId); } catch { if (!disposed) setError('Comments unavailable. Retry when the local connection returns.'); }
      if (!disposed) timer = setTimeout(() => { void refresh(); }, 1000);
    };
    void refresh(); return () => { disposed = true; clearTimeout(timer); };
  }, [host, taskId, revision]);
  useEffect(() => {
    if (!enabled) { setMarkers([]); return; }
    const update = () => {
      const state = context.state(); const next: typeof markers = [];
      if (!state.pending && !state.textDraftDirty) snapshot.comments.forEach((comment, index) => {
        if (comment.status !== 'open' || snapshot.staleIds.includes(comment.id) || comment.anchor.baseTaskRevision !== state.manifest?.taskRevision) return;
        const board = state.artboards[comment.anchor.artboardId];
        const frame = [...context.shell.querySelectorAll('iframe')].find(item => item.closest('[data-dc-artboard]')?.getAttribute('data-dc-artboard') === comment.anchor.artboardId);
        if (!board || !frame || !renderedFrame(frame, board) || !visibleFrameRect(frame)) return;
        const rect = frame.getBoundingClientRect(); const node = comment.anchor.nodeId ? frame.contentDocument?.querySelector(`[data-dc-id="${comment.anchor.nodeId}"]`) : undefined;
        if (comment.anchor.nodeId && !node) return;
        const local = node?.getBoundingClientRect() ?? comment.anchor.region ?? { x: 12, y: 12 };
        const x = rect.x + local.x * rect.width / board.width; const y = rect.y + local.y * rect.height / board.height;
        const clip = visibleFrameRect(frame)!; if (x < clip.x || y < clip.y || x >= clip.x + clip.width || y >= clip.y + clip.height) return;
        next.push({ id: comment.id, x, y, number: index + 1 });
      });
      setMarkers(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
    }; update(); const timer = setInterval(update, 200); return () => clearInterval(timer);
  }, [enabled, context, snapshot]);
  const mutate = async (action: () => Promise<unknown>) => { if (busy) return false; setBusy(true); setError(''); try { await action(); return true; } catch { setError('Comments changed or could not be saved. Review the current comments and retry explicitly.'); return false; } finally { setBusy(false); } };
  const copy = async (comments: CommentV1[]) => {
    const sections = comments.map(comment => {
      const { artboardId, nodeId, region, baseTaskRevision, baseArtboardRevision } = comment.anchor;
      const stale = snapshot.staleIds.includes(comment.id) || baseTaskRevision !== revision;
      const target = [`Comment ${comment.id}`, `artboard ${artboardId}`];
      if (nodeId) target.push(`node ${nodeId}`);
      if (region) target.push(`region ${JSON.stringify(region)}`);
      target.push(`task revision ${baseTaskRevision}`, `artboard revision ${baseArtboardRevision}`);
      if (stale) target.push('Stale anchor');
      const body = comment.body.split(/\r\n|\r|\n/).map(line => `> ${line}`).join('\n');
      return `${target.join(' · ')}\n${body}`;
    });
    const prompt = [`Design task ${taskId}`, 'Address only the Studio comments listed below. Check each anchor against the current design first. If a stale anchor cannot be verified, report the conflict. Resolve only comments you address.', ...sections].join('\n\n');
    try { await navigator.clipboard.writeText(prompt); }
    catch { return prompt; }
  };
  const anchorFrame = anchor ? [...context.shell.querySelectorAll('iframe')].find(frame => frame.closest('[data-dc-artboard]')?.getAttribute('data-dc-artboard') === anchor.artboardId) : undefined;
  const anchorBoard = anchor ? state.artboards[anchor.artboardId] : undefined;
  const frameRect = anchorFrame?.getBoundingClientRect();
  const anchorRect = anchor?.nodeId ? anchorFrame?.contentDocument?.querySelector(`[data-dc-id="${anchor.nodeId}"]`)?.getBoundingClientRect() : anchor?.region;
  const composer = frameRect && anchorBoard ? {
    '--comment-anchor-x': `${frameRect.x + (anchorRect?.x ?? 20) * frameRect.width / anchorBoard.width + 20}px`,
    '--comment-anchor-y': `${frameRect.y + (anchorRect?.y ?? 20) * frameRect.height / anchorBoard.height + 24}px`,
  } as CSSProperties : undefined;
  const invalid = baseRevision !== snapshot.revision || anchor?.baseTaskRevision !== revision;
  return <div hidden={!enabled} className="comment-mode" data-dc-comment-chrome="">
    {(error || notice) && <p className="comment-error" role="alert">{error || notice}</p>}
    {hover && !anchor && <div className="comment-hover" style={{ left: hover.x, top: hover.y, width: hover.width, height: hover.height }} />}
    {markers.map(marker => <button type="button" key={marker.id} onClick={() => context.shell.querySelector(`[data-comment-id="${marker.id}"]`)?.scrollIntoView({ block: 'nearest' })} className="comment-marker" style={{ left: marker.x, top: marker.y }} aria-label={`Comment ${marker.number}`}>{marker.number}</button>)}
    <CommentTray onClose={onClose} comments={snapshot.comments} staleIds={snapshot.staleIds} artboardNames={artboardNames} revision={snapshot.revision} busy={busy} onCopy={copy}
      onResolve={(commentId, baseRevision, status) => { void mutate(() => host.update(taskId, { commentId, baseRevision, status, resolvedBy: 'user' })); }}
      onDelete={(commentId, baseRevision) => { void mutate(() => host.remove(taskId, { commentId, baseRevision })); }}
      onEdit={(commentId, body, baseRevision) => mutate(() => host.update(taskId, { commentId, body, baseRevision }))} />
    {anchor && <form role="dialog" aria-label="New comment" className="comment-composer" style={composer} onSubmit={event => { event.preventDefault(); if (!invalid && body.trim()) void mutate(() => host.create(taskId, { baseRevision, anchor, body })).then(saved => { if (saved) onClearAnchor(); }); }}>
      <header className="comment-composer-header">
        <span className="comment-composer-icon"><Icon name="comment" /></span>
        <div>
          <h2>New comment</h2>
          <p>{anchor.nodeId ? 'Element' : anchor.region ? 'Region' : 'Artboard'}{anchorBoard && ` · ${anchorBoard.name}`}</p>
        </div>
      </header>
      <textarea aria-label="Comment body" placeholder="Write your feedback…" autoFocus maxLength={4096} value={body} onChange={event => setBody(event.target.value)} />
      {invalid && <p role="alert">Design or comments changed. Cancel and choose the anchor again.</p>}
      <footer className="comment-composer-footer">
        <small>{body.length}/4096</small>
        <div className="comment-form-actions">
          <button disabled={busy} type="button" onClick={onClearAnchor} aria-label="Cancel comment">Cancel</button>
          <button className="comment-primary" disabled={busy || invalid || !body.trim()} type="submit">Save comment</button>
        </div>
      </footer>
    </form>}
  </div>;
}
