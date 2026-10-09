import Moveable from 'moveable';
import Selecto from 'selecto';
import type { Editor } from 'grapesjs';
import type { ArtboardDocumentV1 } from '@designcanvas/core';
import type { StudioStore } from '../state/studio-store.js';
import { endDrag, layoutMode } from '../editor/layout.js';
import { assertEditable, layers, patchProperties, record } from '../editor/commands.js';
import type { Operation } from '../editor/commands.js';
export function attachGestures(editor: Editor, document: ArtboardDocumentV1, store: StudioStore) {
  let cleanup = () => {}; let updateSelection = (_ids: string[]) => {};
  const mount = () => {
    cleanup();
    const body = editor.Canvas.getBody(); if (!body) return;
    editor.getWrapper()?.onAll(component => component.set({ draggable: false, droppable: false, selectable: false, hoverable: false, editable: false, resizable: false }));
    for (const node of document.nodes) {
      const element = body.querySelector<HTMLElement>(`[data-dc-id="${node.id}"]`);
      if (element && node.hidden) element.style.display = 'none';
    }
    const moveable = new Moveable(body, { target: null, draggable: true, resizable: true, snappable: true, snapThreshold: 5, elementGuidelines: Array.from(body.querySelectorAll<HTMLElement>('[data-dc-id]')), origin: false, container: body });
    const selecto = new Selecto({ container: body, dragContainer: body, selectableTargets: ['[data-dc-id]'], selectByClick: true, selectFromInside: false, hitRate: 0, toggleContinueSelect: 'shift', keyContainer: body.ownerDocument.defaultView! });
    let targets: HTMLElement[] = []; let changed = false;
    const originals = new Map<HTMLElement, string>();
    const setSelection = (ids: string[]) => {
      const next = ids.flatMap(id => { const target = body.querySelector<HTMLElement>(`[data-dc-id="${id}"]`); return target ? [target] : []; });
      if (next.length === targets.length && next.every((target, index) => target === targets[index])) return;
      targets = next;
      // Assigning target schedules its own measurement. An immediate updateRect here
      // queues stale null-target state and resets dragInfo after the first dragStart.
      moveable.target = targets.length === 0 ? null : targets.length === 1 ? targets[0]! : targets; selecto.setSelectedTargets(targets);
    };
    updateSelection = setSelection; setSelection(store.state.selected);
    // Selecto owns background marquee; node presses belong to Moveable. Starting both
    // libraries on the same press cancels Moveable's drag state midway through a gesture.
    selecto.on('dragStart', event => { if ((event.inputEvent.target as Element).closest('[data-dc-id],.moveable-control-box')) event.stop(); });
    selecto.on('selectEnd', event => { if (store.state.pending) return; const ids = event.selected.map(element => element.getAttribute('data-dc-id')!).filter(Boolean); store.select(ids); setSelection(ids); });
    const start = () => {
      try { assertEditable(document, targets.map(target => target.dataset.dcId!)); store.begin(); changed = false; for (const target of targets) originals.set(target, target.getAttribute('style') ?? ''); return true; }
      catch (error) { store.fail(error); return false; }
    };
    const reset = () => { for (const [target, style] of originals) target.setAttribute('style', style); originals.clear(); };
    const finish = (operations: Operation[]) => { reset(); if (changed) void store.end(operations); else store.cancel(); };
    moveable.on('dragStart', event => { if (!start()) event.stop(); });
    moveable.on('drag', event => { changed = true; (event.target as HTMLElement).style.transform = event.transform; });
    const dragOperations = (target: HTMLElement, delta: number[]): Operation[] => {
      const id = target.dataset.dcId!; const layer = layers(document).find(item => item.id === id)!;
      const rect = target.parentElement?.getBoundingClientRect();
      const computed = target.parentElement ? body.ownerDocument.defaultView!.getComputedStyle(target.parentElement) : undefined;
      const mode = computed?.display.includes('grid') ? 'Grid' : computed?.display.includes('flex') ? computed.flexDirection.startsWith('column') ? 'Column' : 'Row' : layoutMode(layer.parent);
      const siblings = Array.from(target.parentElement?.children ?? []).filter(element => element.hasAttribute('data-dc-id'));
      const center = target.getBoundingClientRect();
      const index = siblings.filter(element => element !== target).filter(element => { const box = element.getBoundingClientRect(); return mode === 'Column' ? box.y + box.height / 2 < center.y + center.height / 2 : box.x + box.width / 2 < center.x + center.width / 2; }).length;
      const parentStyle = record(layer.parent.style) ? layer.parent.style : {};
      const columns = String(parentStyle['grid-template-columns'] ?? '').match(/repeat\((\d+)/)?.[1];
      return endDrag(document, id, { x: delta[0] ?? 0, y: delta[1] ?? 0, mode, index, column: Math.max(1, Math.round((center.x - (rect?.x ?? 0)) / Math.max(1, (rect?.width ?? document.width) / Number(columns ?? 3))) + 1), row: Math.max(1, Math.round((center.y - (rect?.y ?? 0)) / Math.max(1, center.height)) + 1) });
    };
    moveable.on('dragEnd', event => { try { finish(event.lastEvent ? dragOperations(event.target as HTMLElement, event.lastEvent.beforeTranslate) : []); } catch (error) { reset(); store.cancel(); store.fail(error); } });
    moveable.on('resizeStart', event => { if (!start()) event.stop(); });
    moveable.on('resize', event => { changed = true; const target = event.target as HTMLElement; target.style.width = `${event.width}px`; target.style.height = `${event.height}px`; target.style.transform = event.drag.transform; });
    const resizeOperations = (target: HTMLElement, delta?: number[]) => {
      const operations = [...patchProperties(document, [target.dataset.dcId!], ['style', 'width'], target.style.width), ...patchProperties(document, [target.dataset.dcId!], ['style', 'height'], target.style.height)];
      const display = target.parentElement ? body.ownerDocument.defaultView!.getComputedStyle(target.parentElement).display : '';
      if (delta && delta.some(value => value !== 0) && !display.includes('flex') && !display.includes('grid')) operations.push(...endDrag(document, target.dataset.dcId!, { x: delta[0] ?? 0, y: delta[1] ?? 0, mode: 'Free' }));
      return operations;
    };
    moveable.on('resizeEnd', event => { try { finish(resizeOperations(event.target as HTMLElement, event.lastEvent?.drag.beforeDist)); } catch (error) { reset(); store.cancel(); store.fail(error); } });
    moveable.on('dragGroupStart', event => { if (!start()) event.stop(); });
    moveable.on('dragGroup', event => { changed = true; for (const child of event.events) (child.target as HTMLElement).style.transform = child.transform; });
    moveable.on('dragGroupEnd', event => {
      try {
        let next = document; const operations: Operation[] = [];
        for (const child of event.events) if (child.lastEvent) {
          for (const operation of dragOperations(child.target as HTMLElement, child.lastEvent.beforeTranslate)) if (operation.type === 'artboard.replace') {
            const computed = body.ownerDocument.defaultView!.getComputedStyle((child.target as HTMLElement).parentElement!);
            const reorder = endDrag(next, (child.target as HTMLElement).dataset.dcId!, { x: child.lastEvent.beforeTranslate[0], y: child.lastEvent.beforeTranslate[1], mode: computed.flexDirection.startsWith('column') ? 'Column' : 'Row' });
            const replacement = reorder[0]; if (replacement?.type === 'artboard.replace') next = replacement.artboard;
          } else operations.push(operation);
        }
        finish(next !== document ? [{ type: 'artboard.replace', artboard: next }, ...operations] : operations);
      } catch (error) { reset(); store.cancel(); store.fail(error); }
    });
    moveable.on('resizeGroupStart', event => { if (!start()) event.stop(); });
    moveable.on('resizeGroup', event => { changed = true; for (const child of event.events) { const target = child.target as HTMLElement; target.style.width = `${child.width}px`; target.style.height = `${child.height}px`; target.style.transform = child.drag.transform; } });
    moveable.on('resizeGroupEnd', event => { try { finish(event.events.flatMap(child => resizeOperations(child.target as HTMLElement, child.lastEvent?.drag.beforeDist))); } catch (error) { reset(); store.cancel(); store.fail(error); } });
    const down = (event: MouseEvent) => {
      if (event.button !== 0) return;
      const target = (event.target as Element).closest<HTMLElement>('[data-dc-id]');
      if (!target || (event.target as Element).closest('.moveable-control-box')) return;
      if (event.shiftKey) { const id = target.dataset.dcId!; const ids = targets.map(item => item.dataset.dcId!); const next = ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id]; store.select(next); setSelection(next); return; }
      if (!targets.includes(target)) {
        const ready = moveable.waitToChangeTarget();
        store.select([target.dataset.dcId!]); setSelection([target.dataset.dcId!]);
        event.stopPropagation(); void ready.then(() => moveable.dragStart(event));
      }
    };
    body.addEventListener('mousedown', down);
    cleanup = () => { body.removeEventListener('mousedown', down); moveable.destroy(); selecto.destroy(); };
  };
  editor.on('load', mount);
  return { select: (ids: string[]) => updateSelection(ids), destroy: () => { editor.off('load', mount); cleanup(); } };
}
