import { createContext, useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import type { CSSProperties } from 'react';
import type { CommentAnchorV1, CommentV1 } from '@designcanvas/core';
import type { CommentHost } from './CommentHost.js';
import type { CommentTargetContext } from './attach-comment-targets.js';
import { CommentTray } from './CommentTray.js';
import { renderedFrame } from '../annotations/rendered-frame.js';
import { Icon } from '../canvas/Icons.js';
export const CommentTargets = createContext<(CommentTargetContext & { onAnchor: (anchor: CommentAnchorV1) => void }) | undefined>(undefined);
export function CommentMode({ enabled, host, taskId, onClose, context, anchor, baseRevision, notice, onClearAnchor }: {
  enabled: boolean; host: CommentHost; taskId: string; onClose: () => void;
  context: CommentTargetContext; baseRevision: number; notice: string; anchor: CommentAnchorV1 | undefined; onClearAnchor: () => void;
}) {
  const snapshot = useSyncExternalStore(host.onChange, host.snapshot); const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [markers, setMarkers] = useState<{ id: string; board: HTMLElement; x: number; y: number; number: number }[]>([]);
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
    const world = context.shell.querySelector('.canvas-world');
    if (!world) return;
    const openComments = snapshot.comments.filter(comment => comment.status === 'open');
    let animation = 0;
    const schedule = () => { if (!animation) animation = requestAnimationFrame(update); };
    const documents = new Set<Document>();
    const update = () => {
      animation = 0;
      for (const doc of documents) doc.removeEventListener('scroll', schedule, true);
      documents.clear();
      const next: typeof markers = [];
      const current = context.state();
      if (!current.pending && !current.textDraftDirty) openComments.forEach((comment, index) => {
        const { artboardId, nodeId, region } = comment.anchor;
        const status = snapshot.anchorStates[comment.id];
        if (snapshot.taskRevision !== current.manifest?.taskRevision || (status !== 'current' && status !== 'changed')) return;
        const board = world.querySelector<HTMLElement>(`article[data-dc-artboard="${artboardId}"]`);
        const frame = board?.querySelector('iframe');
        const model = current.artboards[artboardId];
        if (!board || !frame || !model || !renderedFrame(frame, model)) return;
        const doc = frame.contentDocument!;
        const node = nodeId ? doc.querySelector(`[data-dc-id="${nodeId}"]`) : undefined;
        if (nodeId && !node) return;
        if (node) documents.add(doc);
        const { x, y } = node?.getBoundingClientRect() ?? region ?? { x: 12, y: 12 };
        if (x < 0 || y < 0 || x >= model.width || y >= model.height) return;
        next.push({ id: comment.id, board, x, y, number: index + 1 });
      });
      for (const doc of documents) doc.addEventListener('scroll', schedule, true);
      setMarkers(next);
    };
    const observer = new MutationObserver(records => {
      if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(node =>
        node instanceof Element && (node.matches('iframe') || node.querySelector('iframe'))))) schedule();
    });
    observer.observe(world, { childList: true, subtree: true });
    world.addEventListener('load', schedule, true);
    window.addEventListener('resize', schedule);
    schedule();
    return () => {
      observer.disconnect();
      world.removeEventListener('load', schedule, true);
      window.removeEventListener('resize', schedule);
      for (const doc of documents) doc.removeEventListener('scroll', schedule, true);
      cancelAnimationFrame(animation);
    };
  }, [enabled, context, snapshot, revision, state.pending, state.textDraftDirty, state.artboards]);
  const mutate = async (action: () => Promise<unknown>) => { if (busy) return false; setBusy(true); setError(''); try { await action(); return true; } catch { setError('Comments changed or could not be saved. Review the current comments and retry explicitly.'); return false; } finally { setBusy(false); } };
  const copy = async (comments: CommentV1[], note: string) => {
    const quote = (value: string) => value.split(/\r\n|\r|\n/).map(line => `> ${line}`).join('\n');
    const sections = comments.map(comment => {
      const { artboardId, nodeId, region, baseTaskRevision, baseArtboardRevision } = comment.anchor;
      const status = snapshot.taskRevision === revision ? snapshot.anchorStates[comment.id] : 'unverified';
      const target = [`Comment ${comment.id}`, `artboard ${artboardId}`];
      if (nodeId) target.push(`node ${nodeId}`);
      if (region) target.push(`region ${JSON.stringify(region)}`);
      target.push(`task revision ${baseTaskRevision}`, `artboard revision ${baseArtboardRevision}`);
      if (status !== 'current') target.push(`anchor: ${status ?? 'unverified'}`);
      return `${target.join(' · ')}\n${quote(comment.body)}`;
    });
    const prompt = [`Design task ${taskId}`, 'Address only the Studio comments listed below for this request. Read the current task comments and verify each listed body, status and target before editing. Leave conflicts open. Resolve only addressed IDs. Then re-read all task comments and report how many you addressed, conflicts and the total still open, including unselected comments.', ...(note ? [`Batch note\n${quote(note)}`] : []), ...sections].join('\n\n');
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
    {enabled && markers.map(marker => createPortal(<button type="button" data-dc-comment-chrome="" onClick={() => context.shell.querySelector(`[data-comment-id="${marker.id}"]`)?.scrollIntoView({ block: 'nearest' })} className="comment-marker" style={{ left: marker.x, top: marker.y }} aria-label={`Comment ${marker.number}`}>{marker.number}</button>, marker.board, marker.id))}
    <CommentTray resetHistory={!enabled || !!anchor} onClose={onClose} comments={snapshot.comments} anchorStates={snapshot.anchorStates} artboardNames={artboardNames} revision={snapshot.revision} busy={busy} onCopy={copy}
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
