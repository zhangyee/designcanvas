import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { ArtboardEditor } from '../src/editor/ArtboardEditor.js';
import { createEditor } from '../src/editor/create-editor.js';
import { wrapperArtboard, goldenArtboard } from './fixtures/golden-corpus.js';
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
it('disables Grapes telemetry and external icon resources for the local-first editor', () => {
  const container = document.createElement('div'); document.body.append(container);
  const active = createEditor(container, wrapperArtboard);
  expect(active.editor.getConfig().telemetry).toBe(false);
  expect(active.editor.getConfig().cssIcons).toBe('');
  active.destroy(); container.remove();
});
it('destroys the previous real editor before loading a different canonical artboard and unmounts cleanly', async () => {
  const container = document.createElement('div'); document.body.append(container);
  const root = createRoot(container);
  act(() => root.render(<ArtboardEditor document={wrapperArtboard} />));
  expect(container.querySelectorAll('.gjs-editor')).toHaveLength(1);
  const firstFrame = container.querySelector('iframe');
  const mounted = new Set<Element>(container.querySelectorAll('.gjs-editor'));
  let peakEditors = mounted.size;
  const editorNodes = (node: Node) => node instanceof Element ? [...(node.matches('.gjs-editor') ? [node] : []), ...node.querySelectorAll('.gjs-editor')] : [];
  const observer = new MutationObserver(records => {
    for (const record of records) {
      record.removedNodes.forEach(node => editorNodes(node).forEach(editor => mounted.delete(editor)));
      record.addedNodes.forEach(node => editorNodes(node).forEach(editor => mounted.add(editor)));
      peakEditors = Math.max(peakEditors, mounted.size);
    }
  });
  observer.observe(container, { childList: true, subtree: true });
  act(() => root.render(<ArtboardEditor document={goldenArtboard} />));
  await Promise.resolve();
  expect(peakEditors).toBe(1);
  expect(firstFrame?.isConnected).toBe(false);
  expect(container.querySelectorAll('.gjs-editor')).toHaveLength(1);
  act(() => root.unmount());
  expect(container.querySelectorAll('.gjs-editor')).toHaveLength(0);
  observer.disconnect();
  container.remove();
});
