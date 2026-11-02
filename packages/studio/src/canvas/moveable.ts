import Moveable from 'moveable';
import { attachInlineText } from '../editor/inline-text.js';
import Selecto from 'selecto';
import type { Editor } from 'grapesjs';
import type { ArtboardDocumentV1 } from '@designcanvas/core';
import type { StudioStore } from '../state/studio-store.js';
import { endDrag, layoutMode } from '../editor/layout.js';
import { assertEditable, layers, patchProperties, record } from '../editor/commands.js';
import type { Operation } from '../editor/commands.js';
import { registerEditorChrome } from '../annotations/editor-chrome.js';
export function attachGestures(editor: Editor, document: ArtboardDocumentV1, store: StudioStore) {
  let mountedBody: HTMLElement | undefined;
  let cleanup = () => {}; let updateSelection = (_ids: string[]) => {};
  const mount = () => {
    const body = editor.Canvas.getBody(); if (!body || body === mountedBody) return;
    // Reordering keyed hosts can replace the iframe browsing context without
    // replacing its canonical document or editor. Retire old document listeners
    // and tool ownership, then bind only to the newly rendered body.
    cleanup(); mountedBody = body;
    editor.getWrapper()?.onAll(component => component.set({ draggable: false, droppable: false, selectable: false, hoverable: false, editable: false, resizable: false }));
    for (const node of document.nodes) {
      const element = body.querySelector<HTMLElement>(`[data-dc-id="${node.id}"]`);
      if (element && node.hidden) element.style.display = 'none';
    }
    // Capture only nodes these synchronous tool constructors append, not similarly
    // named canonical design elements. Selecto has no public element getter.
    const existingChildren = new Set(body.children);
    const moveable = new Moveable(body, { target: null, draggable: true, resizable: true, snappable: true, snapThreshold: 5, elementGuidelines: Array.from(body.querySelectorAll<HTMLElement>('[data-dc-id]')), origin: false, container: body });
    const selecto = new Selecto({ container: body, dragContainer: body, selectableTargets: ['[data-dc-id]'], selectByClick: true, selectFromInside: false, hitRate: 0, toggleContinueSelect: 'shift', keyContainer: body.ownerDocument.defaultView! });
    const unregisterChrome = registerEditorChrome(body.ownerDocument, [moveable.getControlBoxElement(), ...Array.from(body.children).filter(element => !existingChildren.has(element))]);
    const inline = attachInlineText(body, document, store);
    let targets: HTMLElement[] = []; let changed = false;
    let gesture: object | undefined;
    const originals = new Map<HTMLElement, string>();
    const origins = new Map<HTMLElement, { x: number; y: number }>();
    const setSelection = (ids: string[]) => {
      inline.select(ids);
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
    const start = (owner: object) => {
      if (inline.editing) return false;
      let began = false;
      try { assertEditable(document, targets.map(target => target.dataset.dcId!)); store.begin(); began = true; gesture = owner; changed = false; for (const target of targets) {
        originals.set(target, target.getAttribute('style') ?? '');
        const computed = body.ownerDocument.defaultView!.getComputedStyle(target);
        // offsetLeft/Top are used pixels in the actual containing block, unlike
        // canonical left/top which may come from CSS, percentages, or normal flow.
        origins.set(target, { x: target.offsetLeft - (parseFloat(computed.marginLeft) || 0), y: target.offsetTop - (parseFloat(computed.marginTop) || 0) });
      } return true; }
      catch (error) { if (began) abort(owner); store.fail(error); return false; }
    };
    const reset = () => { for (const [target, style] of originals) target.setAttribute('style', style); originals.clear(); origins.clear(); };
    const abort = (owner = gesture) => { if (!owner || gesture !== owner) return; gesture = undefined; moveable.stopDrag(); reset(); store.cancel(); };
    const finish = (owner: object, operations: Operation[]) => { if (gesture !== owner) return; gesture = undefined; reset(); if (changed) void store.end(operations); else store.cancel(); };
    moveable.on('dragStart', event => { if (!start(event.datas)) event.stop(); });
    moveable.on('drag', event => { if (gesture !== event.datas) return; changed = true; (event.target as HTMLElement).style.transform = event.transform; });
    const dragOperations = (target: HTMLElement, delta: number[]): Operation[] => {
      const id = target.dataset.dcId!; const layer = layers(document).find(item => item.id === id)!;
      const rect = target.parentElement?.getBoundingClientRect();
      const computed = target.parentElement ? body.ownerDocument.defaultView!.getComputedStyle(target.parentElement) : undefined;
      const mode = computed?.display.includes('grid') ? 'Grid' : computed?.display.includes('flex') ? computed.flexDirection.startsWith('column') ? 'Column' : 'Row' : layoutMode(layer.parent);
      const siblings = Array.from(target.parentElement?.children ?? []).filter(element => element.hasAttribute('data-dc-id'));
      const center = target.getBoundingClientRect();
      const index = siblings.filter(element => element !== target).filter(element => { const box = element.getBoundingClientRect(); return mode === 'Column' ? box.y + box.height / 2 < center.y + center.height / 2 : box.x + box.width / 2 < center.x + center.width / 2; }).length;
      const track = (tracks: string, gap: string, position: number) => {
        const sizes = tracks.replace(/\[[^\]]*\]/g, '').match(/[\d.]+px/g)?.map(Number.parseFloat) ?? [];
        if (!sizes.length) throw new Error('GRID_GEOMETRY_UNAVAILABLE');
        let start = 0; let nearest = 0; let distance = Infinity;
        sizes.forEach((size, i) => { const next = Math.abs(position - start); if (next < distance) { nearest = i; distance = next; } start += size + (parseFloat(gap) || 0); }); return nearest + 1;
      };
      const targetStyle = body.ownerDocument.defaultView!.getComputedStyle(target);
      const span = (start: string, end: string) => end.startsWith('span ') ? parseInt(end.slice(5)) : Math.max(1, (parseInt(end) - parseInt(start)) || 1);
      const grid = mode === 'Grid' && computed && rect ? {
        column: track(computed.gridTemplateColumns, computed.columnGap, center.x - rect.x - (parseFloat(computed.borderLeftWidth) || 0) - (parseFloat(computed.paddingLeft) || 0) + (target.parentElement?.scrollLeft ?? 0)),
        row: track(computed.gridTemplateRows, computed.rowGap, center.y - rect.y - (parseFloat(computed.borderTopWidth) || 0) - (parseFloat(computed.paddingTop) || 0) + (target.parentElement?.scrollTop ?? 0)),
        columnSpan: span(targetStyle.gridColumnStart, targetStyle.gridColumnEnd), rowSpan: span(targetStyle.gridRowStart, targetStyle.gridRowEnd),
      } : {};
      return endDrag(document, id, { x: delta[0] ?? 0, y: delta[1] ?? 0, mode, index, ...(origins.has(target) ? { origin: origins.get(target)! } : {}), ...grid });
    };
    moveable.on('dragEnd', event => { if (gesture !== event.datas) return; try { finish(event.datas, event.lastEvent ? dragOperations(event.target as HTMLElement, event.lastEvent.beforeTranslate) : []); } catch (error) { abort(event.datas); store.fail(error); } });
    moveable.on('resizeStart', event => { if (!start(event.datas)) event.stop(); });
    moveable.on('resize', event => { if (gesture !== event.datas) return; changed = true; const target = event.target as HTMLElement; target.style.width = `${event.width}px`; target.style.height = `${event.height}px`; target.style.transform = event.drag.transform; });
    const resizeOperations = (target: HTMLElement, delta?: number[]) => {
      const operations = [...patchProperties(document, [target.dataset.dcId!], ['style', 'width'], target.style.width), ...patchProperties(document, [target.dataset.dcId!], ['style', 'height'], target.style.height)];
      const display = target.parentElement ? body.ownerDocument.defaultView!.getComputedStyle(target.parentElement).display : '';
      if (delta && delta.some(value => value !== 0) && !display.includes('flex') && !display.includes('grid')) operations.push(...endDrag(document, target.dataset.dcId!, { x: delta[0] ?? 0, y: delta[1] ?? 0, mode: 'Free', ...(origins.has(target) ? { origin: origins.get(target)! } : {}) }));
      return operations;
    };
    moveable.on('resizeEnd', event => { if (gesture !== event.datas) return; try { finish(event.datas, resizeOperations(event.target as HTMLElement, event.lastEvent?.drag.beforeDist)); } catch (error) { abort(event.datas); store.fail(error); } });
    moveable.on('dragGroupStart', event => { if (!start(event.datas)) event.stop(); });
    moveable.on('dragGroup', event => { if (gesture !== event.datas) return; changed = true; for (const child of event.events) (child.target as HTMLElement).style.transform = child.transform; });
    moveable.on('dragGroupEnd', event => {
      if (gesture !== event.datas) return;
      try {
        let next = document; const operations: Operation[] = [];
        for (const child of event.events) if (child.lastEvent) {
          for (const operation of dragOperations(child.target as HTMLElement, child.lastEvent.beforeTranslate)) if (operation.type === 'artboard.replace') {
            const computed = body.ownerDocument.defaultView!.getComputedStyle((child.target as HTMLElement).parentElement!);
            const reorder = endDrag(next, (child.target as HTMLElement).dataset.dcId!, { x: child.lastEvent.beforeTranslate[0], y: child.lastEvent.beforeTranslate[1], mode: computed.flexDirection.startsWith('column') ? 'Column' : 'Row' });
            const replacement = reorder[0]; if (replacement?.type === 'artboard.replace') next = replacement.artboard;
          } else operations.push(operation);
        }
        finish(event.datas, next !== document ? [{ type: 'artboard.replace', artboard: next }, ...operations] : operations);
      } catch (error) { abort(event.datas); store.fail(error); }
    });
    moveable.on('resizeGroupStart', event => { if (!start(event.datas)) event.stop(); });
    moveable.on('resizeGroup', event => { if (gesture !== event.datas) return; changed = true; for (const child of event.events) { const target = child.target as HTMLElement; target.style.width = `${child.width}px`; target.style.height = `${child.height}px`; target.style.transform = child.drag.transform; } });
    moveable.on('resizeGroupEnd', event => { if (gesture !== event.datas) return; try { finish(event.datas, event.events.flatMap(child => resizeOperations(child.target as HTMLElement, child.lastEvent?.drag.beforeDist))); } catch (error) { abort(event.datas); store.fail(error); } });
    let pendingPress: MouseEvent | undefined;
    let shiftSelectionTarget: HTMLElement | undefined;
    const releasePress = () => { pendingPress = undefined; };
    const down = (event: MouseEvent) => {
      shiftSelectionTarget = undefined;
      if (event.button !== 0 || inline.editing) return;
      const target = (event.target as Element).closest<HTMLElement>('[data-dc-id]');
      if (!target || (event.target as Element).closest('.moveable-control-box')) return;
      // Route the press before a selected ancestor's native Gesto listener.
      // Otherwise it begins the ancestor transaction before this handler changes
      // targets, and replacing that Gesto loses its terminal dragEnd.
      event.stopPropagation();
      if (event.shiftKey) { shiftSelectionTarget = target; const id = target.dataset.dcId!; const ids = targets.map(item => item.dataset.dcId!); const next = ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id]; store.select(next); setSelection(next); return; }
      if (!targets.includes(target)) {
        pendingPress = event;
        const ready = moveable.waitToChangeTarget();
        store.select([target.dataset.dcId!]); setSelection([target.dataset.dcId!]);
        // A quick click can release before the asynchronous target update.
        // Starting that stale press would begin a transaction after mouseup,
        // leaving no corresponding dragEnd to cancel the unchanged gesture.
        event.stopPropagation(); void ready.then(() => { if (pendingPress === event) moveable.dragStart(event); });
      } else {
        // A panel selection updates targets before Croact moves native listeners.
        // The public wrapper flushes its queued target update before starting;
        // an already-started native gesture is ignored by Moveable's own guard.
        moveable.dragStart(event);
      }
    };
    const click = (event: MouseEvent) => {
      const target = shiftSelectionTarget; shiftSelectionTarget = undefined;
      // The parent-owned Shift press already selected the node. Grapes' native
      // selection is disabled and cannot resolve a selectable model here.
      if (target && event.button === 0 && event.shiftKey && (event.target as Element).closest('[data-dc-id]') === target) event.stopPropagation();
    };
    body.addEventListener('mousedown', down, true);
    body.addEventListener('click', click, true);
    body.ownerDocument.addEventListener('mouseup', releasePress, true);
    window.addEventListener('mouseup', releasePress, true);
    cleanup = () => { abort(); inline.destroy(); releasePress(); shiftSelectionTarget = undefined; body.removeEventListener('mousedown', down, true); body.removeEventListener('click', click, true); body.ownerDocument.removeEventListener('mouseup', releasePress, true); window.removeEventListener('mouseup', releasePress, true); unregisterChrome(); moveable.destroy(); selecto.destroy(); };
  };
  editor.on('load', mount); editor.on('canvas:frame:load:body', mount);
  return { select: (ids: string[]) => updateSelection(ids), destroy: () => { editor.off('load', mount); editor.off('canvas:frame:load:body', mount); cleanup(); mountedBody = undefined; } };
}
