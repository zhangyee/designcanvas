import { useLayoutEffect, useRef } from 'react';

/** One roving row across artboards and nested layers. Selection is explicit;
 * Shift navigation extends it. F2 enters hide/lock actions, Escape returns. */
export function useHierarchyTree(revealKey: string, selectionPaths: string[][]) {
  const previousPaths = useRef<string[][]>([]);
  const revealTarget = useRef<string | undefined>(undefined);
  const tree = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const root = tree.current; if (!root) return;
    let current: HTMLElement | undefined;
    let actionRow: HTMLElement | undefined;
    const rows = () => [...root.querySelectorAll<HTMLElement>('[role=treeitem]')];
    const rowOf = (element: Element | null) => element?.closest<HTMLElement>('[role=treeitem]') ?? undefined;
    const rowButtons = (row: HTMLElement) => [...row.querySelectorAll<HTMLButtonElement>(':scope > .hierarchy-row > button')];
    const choose = (row: HTMLElement, shift = false) => {
      const label = rowButtons(row).find(button => button.classList.contains('hierarchy-label'));
      if (label && !label.matches(':disabled')) label.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: shift }));
    };
    const sync = () => {
      const all = rows();
      if (!current?.isConnected || !root.contains(current)) current = all.find(row => row.getAttribute('aria-selected') === 'true') ?? all[0];
      for (const row of all) { row.tabIndex = row === current ? 0 : -1; for (const button of rowButtons(row)) button.tabIndex = -1; }
    };
    const focus = (row: HTMLElement | undefined, select = false) => { if (row) { current = row; sync(); row.focus(); if (select) choose(row, true); } };
    const onFocus = (event: FocusEvent) => {
      if (!(event.target instanceof Element)) return;
      const row = rowOf(event.target); if (!row) return;
      current = row; sync();
      // Pointer selection/disclosure enters the same roving row as keyboard
      // navigation. The flags deliberately retain their action focus.
      if (rowButtons(row).some(button => button === event.target && !button.classList.contains('hierarchy-flag'))) row.focus();
    };
    const key = (event: KeyboardEvent) => {
      if (!(event.target instanceof HTMLElement)) return;
      const row = rowOf(event.target); if (!row) return;
      const actions = rowButtons(row).filter(button => button.classList.contains('hierarchy-flag') && !button.matches(':disabled'));
      if (event.target !== row) {
        // Ordinary controls in the advanced action disclosures keep native keys.
        if (!actions.includes(event.target as HTMLButtonElement)) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); actionRow = undefined; focus(row); }
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault(); event.stopPropagation(); event.target.click();
          // A transaction disables the fieldset and would drop button focus to
          // BODY. Keep keyboard ownership on its row while the save completes.
          focus(row);
        }
        if (event.key === 'Tab') {
          const next = actions.indexOf(event.target as HTMLButtonElement) + (event.shiftKey ? -1 : 1);
          if (actions[next]) { event.preventDefault(); actions[next]!.focus(); }
          else focus(row); // Native Tab exits the row to the next/previous tab stop.
        }
        return;
      }
      if (event.key === 'Escape' && actionRow === row) { event.preventDefault(); event.stopPropagation(); actionRow = undefined; return; }
      if (event.key !== 'F2') actionRow = undefined;
      const all = rows(); const index = all.indexOf(row);
      const disclosure = rowButtons(row).find(button => button.classList.contains('hierarchy-disclosure'));
      if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'ArrowRight', 'ArrowLeft', 'Enter', ' ', 'F2'].includes(event.key)) { event.preventDefault(); event.stopPropagation(); }
      switch (event.key) {
        case 'ArrowDown': focus(all[Math.min(all.length - 1, index + 1)], event.shiftKey); break;
        case 'ArrowUp': focus(all[Math.max(0, index - 1)], event.shiftKey); break;
        case 'Home': focus(all[0], event.shiftKey); break;
        case 'End': focus(all.at(-1), event.shiftKey); break;
        case 'ArrowRight': if (row.getAttribute('aria-expanded') === 'false') disclosure?.click(); else if (row.contains(all[index + 1] ?? null)) focus(all[index + 1]); break;
        case 'ArrowLeft': if (row.getAttribute('aria-expanded') === 'true') disclosure?.click(); else focus(rowOf(row.parentElement)); break;
        case 'Enter': case ' ': choose(row, event.shiftKey); break;
        case 'F2': actionRow = row; actions[0]?.focus(); break;
      }
    };
    sync();
    const observer = new MutationObserver(sync); observer.observe(root, { childList: true, subtree: true });
    root.addEventListener('focusin', onFocus); root.addEventListener('keydown', key);
    return () => { observer.disconnect(); root.removeEventListener('focusin', onFocus); root.removeEventListener('keydown', key); };
  }, []);
  useLayoutEffect(() => {
    const root = tree.current; if (!root) return;
    const previous = previousPaths.current;
    const added = selectionPaths.filter(path => !previous.some(old => old[0] === path[0]));
    const reparented = selectionPaths.filter(path => previous.some(old => old[0] === path[0] && JSON.stringify(old) !== JSON.stringify(path)));
    // Prefer the newly added canvas target. With retained IDs, reveal the last
    // reparented selection; otherwise retain the previous target if still selected.
    const target = added.at(-1)?.[0] ?? reparented.at(-1)?.[0]
      ?? selectionPaths.find(path => path[0] === revealTarget.current)?.[0] ?? selectionPaths.at(-1)?.[0];
    previousPaths.current = selectionPaths; revealTarget.current = target;
    // Ancestor disclosures render after selection. Wait for this specific row,
    // then reveal once for the identity, never on unrelated style refresh.
    const reveal = () => {
      const row = target ? root.querySelector<HTMLElement>(`[data-layer-row="${target}"]`)
        : root.querySelector<HTMLElement>('[role=treeitem][aria-selected=true] > .hierarchy-row');
      if (!row) return;
      // The inspector can scroll the entire hierarchy out of view. Reveal from
      // the inner tree outward, touching only these two owned scrollports.
      for (const scrollport of [root, root.closest<HTMLElement>('.dock-content')]) {
        if (!scrollport) continue;
        const bounds = scrollport.getBoundingClientRect(); const rect = row.getBoundingClientRect();
        const top = bounds.top + scrollport.clientTop; const bottom = top + scrollport.clientHeight;
        if (rect.top < top) scrollport.scrollTop += rect.top - top;
        else if (rect.bottom > bottom) scrollport.scrollTop += rect.bottom - bottom;
      }
      observer.disconnect();
    };
    const observer = new MutationObserver(reveal);
    observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-selected'] });
    reveal(); return () => observer.disconnect();
  }, [revealKey]);
  return tree;
}
