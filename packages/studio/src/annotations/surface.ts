import type { StudioState } from '../state/studio-store.js';
import { createRegionBudget, isDesignPixel, logicalRegion, nearestStableNode, pointInFrame, preferredRegion, visibleRegion } from './hit-test.js';
import type { Region } from './hit-test.js';
import { renderedFrame } from './rendered-frame.js';
export interface AnnotationMetadata { project: string; task: string; variant: string; artboard: string; node?: string; revision: number; label: string }
export interface AnnotationTarget { metadata: AnnotationMetadata; region?: Region }
export interface AnnotationSurface {
  element: HTMLElement;
  resolvePoint(x: number, y: number): AnnotationTarget | undefined;
  resolveRegion(region: Region): AnnotationTarget | undefined;
  resolveArtboard(id: string): AnnotationTarget | undefined;
}
/** Injection seam only; the real active-conversation IAB binding is a Task 12 release gate.
 * No annotation body, send events or lifecycle methods belong to this contract. */
export interface AnnotationAdapter { registerSurface(surface: AnnotationSurface): () => void }
export function detectAnnotationAdapter(host: unknown): AnnotationAdapter | undefined {
  const candidate = (host as { designCanvasAnnotations?: AnnotationAdapter } | undefined)?.designCanvasAnnotations;
  return candidate && typeof candidate.registerSurface === 'function' ? candidate : undefined;
}
export function annotationMetadata(hit: AnnotationMetadata): AnnotationMetadata {
  return { project: hit.project, task: hit.task, variant: hit.variant, artboard: hit.artboard, ...(hit.node ? { node: hit.node } : {}), revision: hit.revision, label: hit.label.replace(/\s+/g, ' ').trim().slice(0, 80) };
}
const registrations = new WeakMap<HTMLElement, () => void>();
export function registerAnnotationSurface(shell: HTMLElement, state: () => StudioState, adapter: AnnotationAdapter): () => void {
  registrations.get(shell)?.();
  const findFrame = (id: string) => [...shell.querySelectorAll('iframe')].find(frame => frame.closest('[data-dc-artboard]')?.getAttribute('data-dc-artboard') === id);
  const target = (id: string, frame: HTMLIFrameElement | undefined, element?: Element): AnnotationTarget | undefined => {
    const current = state(); const document = current.artboards[id];
    const variant = current.manifest?.variants.find(item => item.artboards.some(board => board.id === id));
    if (!document || !variant || !current.manifest || !current.projectHash) return;
    if (!frame) return;
    const displayed = renderedFrame(frame, document); if (!displayed) return;
    const node = element ? nearestStableNode(element, new Set(document.nodes.map(item => item.id))) : undefined;
    return { metadata: annotationMetadata({ project: current.projectHash, task: current.manifest.taskId, variant: variant.id, artboard: id, ...(node ? { node: node.getAttribute('data-dc-id')! } : {}), revision: displayed.taskRevision, label: node?.getAttribute('aria-label') || node?.textContent || document.name }) };
  };
  const surface: AnnotationSurface = {
    element: shell,
    resolveArtboard: id => target(id, findFrame(id)),
    resolvePoint(x, y) {
      const element = shell.ownerDocument.elementFromPoint(x, y);
      if (!element || !shell.contains(element)) return;
      const board = element.closest('[data-dc-artboard]'); const id = board?.getAttribute('data-dc-artboard');
      if (!id || !board) return;
      const frame = board.tagName === 'IFRAME' ? board as HTMLIFrameElement : board.querySelector('iframe');
      if (!frame || !isDesignPixel(frame, x, y)) return;
      return target(id, frame, pointInFrame(frame, x, y) ?? undefined);
    },
    resolveRegion(region) {
      if (![region.x, region.y, region.width, region.height].every(Number.isFinite) || region.width <= 0 || region.height <= 0) return;
      let best: { frame: HTMLIFrameElement; id: string; region: Region } | undefined;
      const budget = createRegionBudget();
      for (const frame of shell.querySelectorAll('iframe')) {
        const id = frame.closest('[data-dc-artboard]')?.getAttribute('data-dc-artboard'); if (!id) continue;
        const visible = visibleRegion(frame, region, budget); if (budget.exhausted) return;
        if (!visible) continue;
        if (!best || preferredRegion(best.region, visible) === visible) best = { frame, id, region: visible };
      }
      if (!best) return;
      const hit = target(best.id, best.frame); const document = state().artboards[best.id];
      if (hit && document) return { ...hit, region: logicalRegion(best.region, best.frame.getBoundingClientRect(), document) };
      return;
    },
  };
  const unregister = adapter.registerSurface(surface);
  let disposed = false;
  const dispose = () => { if (!disposed) { disposed = true; unregister(); if (registrations.get(shell) === dispose) registrations.delete(shell); } };
  registrations.set(shell, dispose); return dispose;
}
