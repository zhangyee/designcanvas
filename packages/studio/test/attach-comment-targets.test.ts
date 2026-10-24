import { afterEach, expect, it, vi } from 'vitest';
import { attachCommentTargets } from '../src/comments/attach-comment-targets.js';
import { recordRenderedFrame } from '../src/annotations/rendered-frame.js';
import { StudioStore } from '../src/state/studio-store.js';
import { board, ids } from './editing-fixture.js';
import type { StudioClient } from '../src/api/client.js';
function fixture() {
  const canonical = board(); const store = new StudioStore({} as StudioClient);
  store.state = { ...store.state, projectHash: 'p', manifest: { taskId: 'task', taskRevision: 3, variants: [{ id: 'variant', artboards: [{ id: canonical.id }] }] } as never, artboards: { [canonical.id]: canonical } };
  const shell = document.createElement('main'); const article = document.createElement('article'); article.dataset.dcArtboard = canonical.id;
  const frame = document.createElement('iframe'); article.append(frame); shell.append(article); document.body.append(shell);
  frame.contentDocument!.body.innerHTML = `<div data-dc-id="${ids[0]}"><button>Save</button></div>`;
  Object.defineProperties(frame, { clientWidth: { value: 800 }, clientHeight: { value: 600 } });
  frame.getBoundingClientRect = () => ({ x: 100, y: 60, left: 100, top: 60, right: 500, bottom: 360, width: 400, height: 300, toJSON() {} });
  document.elementFromPoint = () => frame;
  frame.contentDocument!.elementFromPoint = (x, y) => x < 100 && y < 100 ? frame.contentDocument!.querySelector('button')! : frame.contentDocument!.body;
  recordRenderedFrame(frame, canonical);
  const seen: unknown[] = []; const detach = attachCommentTargets(frame, canonical.id, anchor => seen.push(anchor), { shell, state: store.snapshot });
  return { frame, seen, detach, canonical, store };
}
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });
it('resolves a canonical node in a script-free frame at zoom/pan and captures current task revision', () => {
  const { frame, seen, detach, canonical } = fixture();
  frame.contentDocument!.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 20, clientY: 20 }));
  expect(seen).toEqual([{ artboardId: canonical.id, nodeId: ids[0], baseTaskRevision: 3, baseArtboardRevision: 1 }]);
  detach(); frame.contentDocument!.body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 200, clientY: 200 })); expect(seen).toHaveLength(1);
});
it('blank body produces an artboard anchor and pending or dirty designs cannot anchor', () => {
  const { frame, seen, canonical, store } = fixture();
  frame.contentDocument!.body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 200, clientY: 200 }));
  expect(seen).toEqual([{ artboardId: canonical.id, baseTaskRevision: 3, baseArtboardRevision: 1 }]);
  store.state.pending = true; frame.contentDocument!.body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 200, clientY: 200 }));
  store.state.pending = false; store.state.textDraftDirty = true; frame.contentDocument!.body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 200, clientY: 200 })); expect(seen).toHaveLength(1);
});
it('rejects a stale body and any unowned outer chrome pixel', () => {
  const { frame, seen, canonical } = fixture(); canonical.artboardRevision++;
  frame.contentDocument!.body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 200, clientY: 200 })); expect(seen).toEqual([]);
  canonical.artboardRevision--; document.elementFromPoint = () => document.body;
  frame.contentDocument!.body.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: 200, clientY: 200 })); expect(seen).toEqual([]);
});
