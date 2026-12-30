import type { DrawingMode, DrawingPart, DrawingRegion, ArtboardDocumentV1, TaskReadView, BriefV1, CanvasItemV1 } from '@designcanvas/core';
import type { StudioClient } from '../api/client.js';
import type { Operation } from '../editor/commands.js';
import { TransactionQueue } from '../sync/transaction-queue.js';
import type { RevisionEvent, SaveStatus } from '../sync/transaction-queue.js';
export interface Drawing { mode?: DrawingMode; regions?: DrawingRegion[]; expectedCount?: number; saving?: boolean; committedRevision?: number; drawingId: string; artboardId: string; artboardRevision: number; baseTaskRevision: number; parts: DrawingPart[] }
export interface StudioState {
  drawing?: Drawing | undefined;
  completedDrawings?: Record<string, number>;
  manifest?: TaskReadView; active?: ArtboardDocumentV1 | undefined; selected: string[]; selectedCanvasItemIds: string[]; status: SaveStatus;
  /** Canonical refresh outcome; transport status and diagnostic text are independent. */
  refreshFailed?: boolean;
  textDraftDirty: boolean;
  canvasItemPreview?: CanvasItemV1 | undefined;
  error?: string | undefined; pending: boolean; projectionVersions: Record<string, number>; canUndo: boolean; canRedo: boolean;
  artboards: Record<string, ArtboardDocumentV1>;
  briefConfirmed: boolean;
  brief?: BriefV1 | undefined;
  projectHash?: string | undefined;
  activeVariantId?: string | undefined;
}
interface HistoryEntry { undo: Operation[]; redo: Operation[] }
export class StudioStore {
  state: StudioState = { textDraftDirty: false, selected: [], selectedCanvasItemIds: [], status: 'saved', pending: false, projectionVersions: {}, canUndo: false, canRedo: false, artboards: {}, briefConfirmed: false };
  private listeners = new Set<() => void>(); private queue?: TransactionQueue;
  private updates = Promise.resolve(); private history: HistoryEntry[] = []; private future: HistoryEntry[] = [];
  private ownRevision?: number; private before: StudioState | undefined; private request = 0;
  private gestureBase = 0; private concurrent = false;
  private refreshes = 0;
  /** Own the complete end/recovery lifetime, beyond queue and refresh completion. */
  private endings = 0;
  constructor(readonly client: StudioClient) {}
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.state;
  private update(change: Partial<StudioState>) { this.state = { ...this.state, ...change }; for (const listener of this.listeners) listener(); }
  private schedule(event: RevisionEvent, manifest?: TaskReadView) {
    this.refreshes++; this.update({ pending: true });
    this.updates = this.updates.then(() => this.refresh(event, manifest)).catch(error => { this.update({ status: 'offline', refreshFailed: true }); this.fail(error); }).finally(() => { this.refreshes--; if (!this.refreshes && !this.queue?.pending && !this.endings) this.update({ pending: false }); });
  }
  async load() {
    try {
      const session = await this.client.bootstrap(); const manifest = await this.client.manifest();
      if (manifest.readOnly) { this.update({ manifest, projectHash: session.projectHash }); return; }
      this.queue = new TransactionQueue(manifest.taskId, manifest.taskRevision, async tx => {
        const event = await this.client.command<RevisionEvent>('transaction apply', tx);
        this.ownRevision = event.revision; return event;
      }, event => {
        this.schedule(event);
      });
      const documents = await Promise.all(manifest.variants.flatMap(variant => variant.artboards).map(board => this.client.artboard(board.id)));
      const brief = manifest.briefObject ? await this.client.command<BriefV1 | null>('brief show', {}) : null;
      this.update({ manifest, refreshFailed: false, projectHash: session.projectHash, brief: brief ?? undefined, briefConfirmed: brief?.confirmed === true, artboards: Object.fromEntries(documents.map(document => [document.id, document])) }); const first = manifest.variants.flatMap(variant => variant.artboards)[0]; if (first) await this.activate(first.id);
    } catch (error) { this.fail(error); }
  }
  async activate(id: string) {
    if (this.state.manifest?.readOnly) return;
    const request = ++this.request;
    const busy = () => this.state.pending || this.endings > 0 || this.refreshes > 0 || !!this.queue?.pending;
    if (busy()) {
      // A native blur can submit a draft before the passive board's click.
      // Preserve the latest intent without interrupting its save or refresh.
      await new Promise<void>(resolve => { const unsubscribe = this.subscribe(() => { if (!busy()) { unsubscribe(); resolve(); } }); });
      if (request !== this.request || this.state.manifest?.readOnly || !this.state.manifest?.variants.some(variant => variant.artboards.some(board => board.id === id))) return;
    }
    // Unmount the old editor before fetching another canonical document.
    this.update({ active: undefined, selected: [], selectedCanvasItemIds: [] });
    try { const active = await this.client.artboard(id); if (request === this.request) this.update({ active, activeVariantId: this.state.manifest?.variants.find(variant => variant.artboards.some(board => board.id === id))?.id, artboards: { ...this.state.artboards, [id]: active }, error: undefined }); }
    catch (error) { this.fail(error); }
  }
  async activateVariant(id: string) {
    if (this.state.pending) return;
    const variant = this.state.manifest?.variants.find(item => item.id === id); if (!variant) return;
    ++this.request; this.update({ active: undefined, activeVariantId: id, selected: [], selectedCanvasItemIds: [] });
    if (variant.artboards[0]) await this.activate(variant.artboards[0].id);
  }
  setCanvasItemPreview(canvasItemPreview: CanvasItemV1 | undefined) { this.update({ canvasItemPreview, textDraftDirty: !!canvasItemPreview }); }
  setTextDraftDirty(dirty: boolean) { if (this.state.textDraftDirty !== dirty) this.update({ textDraftDirty: dirty }); }
  select(ids: string[]) { if (!this.state.pending) this.update({ selected: ids, selectedCanvasItemIds: [] }); }
  selectCanvasItems(ids: string[]) {
    if (this.state.pending) return;
    const available = new Set(this.state.manifest?.canvasItems?.map(item => item.id));
    this.update({ selected: [], selectedCanvasItemIds: [...new Set(ids.filter(id => available.has(id)))] });
  }
  begin() {
    if (this.state.manifest?.readOnly) throw new Error('SCHEMA_TOO_NEW: Upgrade DesignCanvas before editing this task');
    if (this.state.pending || this.refreshes || this.state.manifest?.taskRevision !== this.queue?.revision) throw new Error('CONTEXT_REFRESHING');
    this.queue?.begin(); this.gestureBase = this.queue?.revision ?? 0; this.concurrent = false; this.before = structuredClone(this.state); this.update({ pending: true, error: undefined });
  }
  cancel() { this.queue?.cancel(); this.update({ pending: false }); }
  async end(operations: Operation[], remember = true) {
    if (!this.queue) return false;
    this.endings++;
    this.update({ status: 'saving', pending: true });
    try {
      await this.queue.end(operations); await this.updates;
      // The canvas's first Artboard is one reversible gesture, even if notes/text
      // already exist. Other direction changes retain their history barrier.
      const firstCanvasBoard = operations.length === 1 && operations[0]?.type === 'variant.create' && operations[0].artboards.length === 1 && this.before?.manifest?.variants.length === 0;
      if (operations.some(operation => operation.type === 'snapshot.restore' || (remember && !firstCanvasBoard && ['variant.create', 'variant.delete'].includes(operation.type)))) { this.history = []; this.future = []; }
      if (remember && !this.concurrent && this.ownRevision === this.gestureBase + 1 && operations.length && this.before) {
        const undo: Operation[] = []; const restored = new Set<string>(); const restoredItems = new Set<string>();
        for (const operation of [...operations].reverse()) {
          if (operation.type === 'canvas.item.create' || operation.type === 'canvas.item.patch' || operation.type === 'canvas.item.delete') {
            const id = operation.type === 'canvas.item.create' ? operation.item.id : operation.itemId;
            restoredItems.add(id);
          } else if (operation.type === 'node.patch' || operation.type === 'artboard.replace') {
            const id = operation.type === 'node.patch' ? operation.artboardId : operation.artboard.id;
            const document = this.before.artboards[id];
            if (document && !restored.has(id)) { undo.push({ type: 'artboard.replace', artboard: document }); restored.add(id); }
          } else if (operation.type === 'task.rename' && this.before.manifest) undo.push({ type: 'task.rename', name: this.before.manifest.name });
          else if (operation.type === 'variant.rename') {
            const variant = this.before.manifest?.variants.find(variant => variant.id === operation.variantId);
            if (variant) undo.push({ type: 'variant.rename', variantId: variant.id, name: variant.name });
          } else if (operation.type === 'variant.create' && firstCanvasBoard) undo.push({ type: 'variant.delete', variantId: operation.variantId });
          else if (operation.type === 'artboard.create') undo.push({ type: 'artboard.delete', artboardId: operation.artboard.id });
          else if (operation.type === 'artboard.delete') {
            const variant = this.before.manifest?.variants.find(variant => variant.artboards.some(board => board.id === operation.artboardId)); const document = this.before.artboards[operation.artboardId];
            if (variant && document) undo.push({ type: 'artboard.create', variantId: variant.id, artboard: document }, { type: 'artboard.reorder', variantId: variant.id, artboardIds: variant.artboards.map(board => board.id) });
          } else if (operation.type === 'artboard.reorder') {
            const variant = this.before.manifest?.variants.find(variant => variant.id === operation.variantId); if (variant) undo.push({ type: 'artboard.reorder', variantId: variant.id, artboardIds: variant.artboards.map(board => board.id) });
          }
        }
        // Restore exact pre-gesture values and stacking positions in one atomic transaction.
        // Remove every touched survivor first, then insert in original order; this also
        // preserves absent optional style fields and handles multi-item deletion.
        for (const id of restoredItems) if (this.state.manifest?.canvasItems?.some(item => item.id === id)) undo.push({ type: 'canvas.item.delete', itemId: id });
        for (const [index, item] of (this.before.manifest?.canvasItems ?? []).entries()) if (restoredItems.has(item.id)) undo.push({ type: 'canvas.item.create', item: structuredClone(item), index });
        if (undo.length) this.history.push({ undo, redo: structuredClone(operations) }); this.future = [];
      }
      this.update({ status: 'saved', error: undefined });
      return true;
    } catch (error) {
      await this.updates;
      // A missed SSE must not leave the queue/manifest behind the refetched board.
      await this.reconnect(); await this.updates;
      // Remove transient Grapes state even when no remote event accompanied the failure.
      const id = this.state.active?.id;
      if (id) try { this.update({ active: await this.client.artboard(id) }); } catch { /* Offline keeps last canonical state. */ }
      this.update({ status: this.queue.status }); this.fail(error);
      return false;
    } finally { this.endings--; this.before = undefined; this.update({ pending: this.endings > 0 || this.refreshes > 0 || !!this.queue.pending, canUndo: !!this.history.length, canRedo: !!this.future.length }); }
  }
  async execute(operations: Operation[], remember = true, expectedRevision?: number) {
    if (expectedRevision !== undefined && (expectedRevision !== this.state.manifest?.taskRevision || this.state.pending)) { this.fail(new Error('Text draft discarded because the canonical design changed.')); return false; }
    if (this.state.pending || !operations.length) return false;
    if (!this.state.briefConfirmed && operations.some(op => op.type === 'artboard.create')) { this.fail(new Error('BRIEF_CONFIRMATION_REQUIRED')); return false; }
    try { this.begin(); return await this.end(operations, remember); } catch (error) { this.fail(error); return false; }
  }
  draw(delta: Drawing & { offset: number } | null) {
    if (!delta) { if (this.state.drawing) this.update({ drawing: undefined }); return; }
    const prior = this.state.drawing;
    if (delta.offset && (prior?.drawingId !== delta.drawingId || prior.parts.length !== delta.offset)) return;
    const parts = delta.offset && prior ? [...prior.parts, ...delta.parts] : delta.parts;
    this.update({ drawing: { ...(delta.offset && prior?.regions ? { regions: prior.regions } : {}), ...delta, parts } });
  }
  committedDrawing({ drawingId, artboardId, revision }: { drawingId: string; artboardId: string; revision: number }) {
    const drawing = this.state.drawing;
    this.update({
      completedDrawings: { ...this.state.completedDrawings, [artboardId]: revision },
      ...(drawing?.drawingId === drawingId ? { drawing: { ...drawing, saving: true, committedRevision: revision } } : {}),
    });
  }
  releaseDrawing(drawingId: string) {
    if (this.state.drawing?.drawingId === drawingId) this.update({ drawing: undefined });
  }
  receive(event: RevisionEvent) { this.queue?.receive(event); }
  connection(status: 'offline' | 'saved') { if (!this.state.pending && this.state.status !== 'conflict') this.update({ status }); }
  async reconnect() {
    try {
      const manifest = await this.client.manifest(); const previous = this.state.manifest?.variants.flatMap(variant => variant.artboards) ?? [];
      const current = manifest.variants.flatMap(variant => variant.artboards);
      const event = { revision: manifest.taskRevision, changedArtboards: [...new Set([...current.filter(board => previous.find(old => old.id === board.id)?.object !== board.object).map(board => board.id), ...previous.filter(old => !current.some(board => board.id === old.id)).map(board => board.id)])] };
      if (manifest.taskRevision > (this.queue?.revision ?? -1)) this.receive(event);
      else if (manifest.taskRevision !== this.state.manifest?.taskRevision && !this.queue?.pending) this.schedule(event, manifest);
      this.connection('saved');
    } catch { this.connection('offline'); }
  }
  private async refresh(event: RevisionEvent, supplied?: TaskReadView) {
    const manifest = supplied ?? await this.client.manifest(); const versions = { ...this.state.projectionVersions };
    if (event.revision !== this.ownRevision || manifest.taskRevision > (this.state.manifest?.taskRevision ?? 0) + 1 || manifest.taskRevision > event.revision) { this.concurrent = true; this.history = []; this.future = []; }
    const brief = manifest.briefObject === this.state.manifest?.briefObject ? this.state.brief : manifest.briefObject ? (await this.client.command<BriefV1 | null>('brief show', {})) ?? undefined : undefined;
    const briefConfirmed = brief?.confirmed === true;
    const documents = { ...this.state.artboards };
    const previous = this.state.manifest?.variants.flatMap(variant => variant.artboards) ?? [];
    const current = manifest.variants.flatMap(variant => variant.artboards);
    const currentIds = new Set(current.map(board => board.id));
    // An HTTP commit response can overtake an earlier SSE event. The manifest is
    // the complete change set; the event's list alone is only a hint.
    const changed = new Set([...event.changedArtboards, ...current.filter(board => previous.find(old => old.id === board.id)?.object !== board.object).map(board => board.id), ...previous.filter(board => !currentIds.has(board.id)).map(board => board.id)]);
    for (const id of changed) { if (currentIds.has(id)) documents[id] = await this.client.artboard(id); else delete documents[id]; }
    for (const id of changed) versions[id] = manifest.taskRevision;
    let active = this.state.active;
    if (active && changed.has(active.id)) {
      active = documents[active.id];
    }
    const variant = manifest.variants.find(item => item.id === this.state.activeVariantId) ?? manifest.variants[0];
    if (!active) { const first = variant?.artboards[0]; if (first) active = await this.client.artboard(first.id); }
    const available = new Set(active?.nodes.map(node => node.id));
    const canvasIds = new Set(manifest.canvasItems?.map(item => item.id));
    this.update({ manifest, refreshFailed: false, active, activeVariantId: variant?.id, brief, briefConfirmed, artboards: documents, projectionVersions: versions, status: this.state.status === 'offline' ? 'saved' : this.state.status, selected: this.state.selected.filter(id => available.has(id)), selectedCanvasItemIds: this.state.selectedCanvasItemIds.filter(id => canvasIds.has(id)), canUndo: !!this.history.length, canRedo: !!this.future.length });
  }
  async undo() {
    const entry = this.history.at(-1); if (!entry || this.state.pending) return;
    if (await this.execute(entry.undo, false)) { this.history.pop(); this.future.push(entry); this.update({ canUndo: !!this.history.length, canRedo: true }); }
  }
  async redo() {
    const entry = this.future.at(-1); if (!entry || this.state.pending) return;
    if (await this.execute(entry.redo, false)) { this.future.pop(); this.history.push(entry); this.update({ canUndo: true, canRedo: !!this.future.length }); }
  }
  fail(error: unknown) {
    const detail = error as { code?: string; details?: { links?: { artboardId: string; triggerNodeId: string }[] } } | null;
    const message = error instanceof Error ? error.message : String(error);
    this.update({ error: detail?.code === 'ARTBOARD_HAS_INBOUND_LINKS' ? `${detail.code}: ${message}. ${(detail.details?.links ?? []).map(link => `${link.artboardId} / ${link.triggerNodeId}`).join(', ')}` : message });
  }
}

interface ViewPublication {
  pending: Record<string, unknown> | undefined;
  running: Promise<void> | undefined;
  stopped: boolean;
  wake: (() => void) | undefined;
}
const viewPublications = new WeakMap<StudioStore, ViewPublication>();
/** Teardown cancels retry waits and drops pending state, but lets an in-flight request settle. */
export function stopPublishingView(store: StudioStore): void {
  const publication = viewPublications.get(store); if (!publication) return;
  publication.stopped = true; publication.pending = undefined; publication.wake?.();
}
/** Ephemeral view only: coalesce latest state and retry transport failures, never design/comment writes. */
export async function publishView(store: StudioStore, changed: { visibleArtboardIds: string[] }): Promise<void> {
  const state = store.snapshot(); if (!state.manifest || state.manifest.readOnly) return;
  let publication = viewPublications.get(store);
  if (!publication) { publication = { pending: undefined, running: undefined, stopped: false, wake: undefined }; viewPublications.set(store, publication); }
  const current = publication; current.stopped = false;
  current.pending = { schemaVersion: 1, taskId: state.manifest.taskId,
    ...(state.active ? { activeArtboardId: state.active.id } : {}), selectedNodeIds: state.active ? [...state.selected] : [],
    selectedCanvasItemIds: [...state.selectedCanvasItemIds],
    visibleArtboardIds: [...changed.visibleArtboardIds], dirty: state.pending || state.textDraftDirty,
  };
  if (!current.running) current.running = (async () => {
    let delay = 250;
    try { while (!current.stopped && current.pending) {
      const input = current.pending; current.pending = undefined;
      try { await store.client.command('view set', input); delay = 250; }
      catch {
        if (current.stopped) break;
        // A more recent view replaces the failed input; no backlog of old selections.
        current.pending ??= input;
        await new Promise<void>(resolve => {
          const timer = setTimeout(() => { current.wake = undefined; resolve(); }, delay);
          current.wake = () => { clearTimeout(timer); current.wake = undefined; resolve(); };
        });
        delay = Math.min(delay * 2, 4000);
      }
    } } finally { current.running = undefined; if (viewPublications.get(store) === current) viewPublications.delete(store); }
  })();
  await current.running;
}
