import { componentHtml, DesignCanvasError, importArtboardHtml, inlineDeclarations, projectArtboard, styleFromRecord } from '@designcanvas/core';
import type { ArtboardDocumentV1, DesignComponent, DrawingEdit, DrawingPart } from '@designcanvas/core';

function invalid(message: string): never { throw new DesignCanvasError('INVALID_INPUT', message); }

export function drawingRoot(board: ArtboardDocumentV1) {
  const pages = board.projectData.pages as unknown as { component: DesignComponent }[];
  const wrapper = pages?.[0]?.component;
  if (wrapper?.type !== 'wrapper' || !Array.isArray(wrapper.components)) invalid('Drawing requires a board with a component wrapper');
  return wrapper;
}

function fragment(board: ArtboardDocumentV1, html: string) {
  const { width, height, name, semanticSlot } = board;
  const part = importArtboardHtml({ width, height, name, semanticSlot, html });
  const wrapper = drawingRoot(part);
  if (part.projectData.styles || wrapper.style || Object.keys(wrapper.attributes ?? {}).length || !part.nodes.length || part.nodes.some(node => node.hidden)) {
    invalid('Send a visible HTML fragment with inline styles only');
  }
  return { children: wrapper.components!, nodes: part.nodes };
}

function insertMetadata(board: ArtboardDocumentV1, nodes: ArtboardDocumentV1['nodes']) {
  const ids = new Set(board.nodes.map(node => node.id.toLowerCase()));
  for (const node of nodes) {
    if (ids.has(node.id.toLowerCase())) throw new DesignCanvasError('INVALID_NODE_ID', 'Drawing reuses a node ID');
    ids.add(node.id.toLowerCase());
  }
  board.nodes.push(...nodes);
}

export function appendBlock(board: ArtboardDocumentV1, html: string, reset: boolean) {
  const { children, nodes } = fragment(board, html);
  const wrapper = drawingRoot(board);
  if (reset) {
    board.nodes = board.nodes.filter(node => node.id === wrapper.attributes?.['data-dc-id']);
    wrapper.components = [];
  }
  insertMetadata(board, nodes);
  wrapper.components!.push(...children);
  return children.map(node => componentHtml(node)).join('');
}

function updateStyle(component: DesignComponent, patch: Record<string, string | null>) {
  const style = { ...component.style };
  let order = component.dcStyleOrder ?? Object.keys(style);
  for (const [key, value] of Object.entries(patch)) {
    order = order.filter(property => property !== key);
    if (value === null) { delete style[key]; continue; }
    const parsed = inlineDeclarations(key + ':' + value);
    const safe = parsed.style?.[key];
    if (typeof safe !== 'string' || parsed.dcStyleOrder?.length !== 1) invalid('Use one safe CSS value per property');
    style[key] = safe;
    order.push(key);
  }
  component.style = style;
  component.dcStyleOrder = order;
  return styleFromRecord(style, order);
}

export function editBlock(board: ArtboardDocumentV1, edit: DrawingEdit): DrawingPart {
  const { nodeId } = edit;
  const nodes = new Map(board.nodes.map(node => [node.id, node]));
  const matches: { parent: DesignComponent; component: DesignComponent }[] = [];
  function visit(parent: DesignComponent, restricted = false) {
    const meta = nodes.get(parent.attributes?.['data-dc-id'] ?? '');
    const blocked = restricted || meta?.hidden || meta?.locked;
    for (const component of parent.components ?? []) {
      if (component.attributes?.['data-dc-id'] === nodeId) {
        if (blocked) invalid('Cannot edit inside a hidden or locked element');
        matches.push({ parent, component });
      }
      visit(component, blocked);
    }
  }
  visit(drawingRoot(board));
  const metadata = nodes.get(nodeId);
  if (matches.length !== 1 || !metadata) throw new DesignCanvasError('STALE_TARGET', 'Read current context and use a unique existing element ID');
  if (metadata.hidden || metadata.locked) invalid('Choose a visible, unlocked element');
  const { parent, component } = matches[0]!;
  if ('html' in edit || 'remove' in edit) {
    const removed = new Set<string>();
    function collect(node: DesignComponent) {
      const id = node.attributes?.['data-dc-id'];
      if (id && nodes.get(id)?.locked) invalid('Cannot remove or replace a locked descendant');
      if (id) removed.add(id);
      node.components?.forEach(collect);
    }
    collect(component);
    const children = parent.components!;
    const index = children.indexOf(component);
    board.nodes = board.nodes.filter(node => !removed.has(node.id));
    if ('remove' in edit) {
      children.splice(index, 1);
      return { nodeId, remove: true };
    }
    const part = fragment(board, edit.html);
    const replacement = part.children[0];
    if (part.children.length !== 1 || !replacement?.attributes || part.nodes[0]?.id !== replacement.attributes['data-dc-id']) {
      invalid('Replace an element with exactly one HTML root');
    }
    replacement.attributes['data-dc-id'] = nodeId;
    part.nodes[0] = metadata;
    for (const node of part.nodes.slice(1)) {
      const previous = nodes.get(node.id);
      if (previous?.hidden) invalid('Cannot expose a hidden descendant in the preview');
      if (previous?.semanticRole && !node.semanticRole) node.semanticRole = previous.semanticRole;
    }
    insertMetadata(board, part.nodes);
    children[index] = replacement;
    return { nodeId, html: componentHtml(replacement) };
  }
  if (edit.text !== undefined) {
    if (component.components?.some(child => child.type !== 'textnode') || /<[^>]+>/.test(component.content ?? '') ||
        ['br', 'col', 'hr', 'img', 'input', 'wbr'].includes(component.tagName ?? '') || component.type === 'image') {
      invalid('Text edits require a leaf element. Edit a child or replace the subtree explicitly.');
    }
    delete component.content;
    component.components = [{ type: 'textnode', content: edit.text }];
  }
  return { nodeId, ...(edit.text === undefined ? {} : { text: edit.text }), ...(edit.style ? { css: updateStyle(component, edit.style) } : {}) };
}

export function validateDraft(board: ArtboardDocumentV1, part: DrawingPart) {
  const html = projectArtboard(board);
  if (typeof part !== 'string' && !('remove' in part) && !html.includes(`data-dc-id="${part.nodeId}"`)) {
    invalid('Edited element is missing from the sanitized projection');
  }
  if (board.interactions.some(link => !board.nodes.some(node => node.id === link.triggerNodeId))) {
    throw new DesignCanvasError('INVALID_INTERACTION_TRIGGER', 'Preserve linked node IDs when editing a component');
  }
}
