import { z } from 'zod';
import { ArtboardDocumentV1Schema, DesignCanvasError, getObject, isDesignTag, openTask, readTask, UuidSchema } from '@designcanvas/core';
import type { JsonValue } from '@designcanvas/core';
import { parseInput } from '../io.js';
import { TaskInput } from './schema.js';
import type { Command } from './index.js';

type Component = Record<string, JsonValue>;
const isRecord = (value: JsonValue | undefined): value is Component => value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value);
function idOf(component: Component): string | undefined {
  const attrs = component.attributes;
  return isRecord(attrs) && typeof attrs['data-dc-id'] === 'string' ? attrs['data-dc-id'] : undefined;
}
function summary(component: Component) {
  return { ...(idOf(component) ? { id: idOf(component) } : {}), ...(typeof component.tagName === 'string' ? { tagName: component.tagName } : {}), ...(typeof component.type === 'string' ? { type: component.type } : {}) };
}
const voidTags = new Set(['br', 'col', 'hr', 'img', 'input', 'wbr']);
function tagOf(component: Component): string {
  return component.type === 'wrapper' ? 'body' : typeof component.tagName === 'string' ? component.tagName : component.type === 'image' ? 'img' : component.type === 'link' ? 'a' : 'div';
}
function isRenderedElement(component: Component): boolean {
  return component.type !== 'textnode' && (tagOf(component) === 'body' || isDesignTag(tagOf(component)));
}
/** Keep only static component fields used by the projector, never editor extensions/assets. */
function renderedComponent(component: Component): Component {
  const keys = new Set(['type', 'tagName', 'attributes', 'style', 'dcStyleOrder', 'classes', 'src', 'content']);
  const result = Object.fromEntries(Object.entries(component).filter(([key]) => keys.has(key)));
  if (!voidTags.has(tagOf(component)) && Array.isArray(component.components)) result.components = component.components.flatMap<JsonValue>(child => {
    if (typeof child === 'string') return [child];
    if (isRecord(child) && (child.type === 'textnode' || isRenderedElement(child))) return [renderedComponent(child)];
    return [];
  });
  return result;
}
function locate(value: JsonValue | undefined, nodeId: string, parent?: Component, found: { component: Component; parent?: Component }[] = []) {
  if (!isRecord(value) || !isRenderedElement(value)) return found;
  if (idOf(value) === nodeId) found.push({ component: value, ...(parent === undefined ? {} : { parent }) });
  if (!voidTags.has(tagOf(value)) && Array.isArray(value.components)) for (const child of value.components) locate(child, nodeId, value, found);
  return found;
}

export const contextCommands: Record<string, Command> = {
  context: { async execute(project, input) {
    const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
    const value = parseInput(TaskInput.extend({ artboardId: UuidSchema.optional(), nodeId: UuidSchema.optional(), canvasItemId: UuidSchema.optional(), taskRevision: revision.optional(), artboardRevision: revision.optional() })
      .refine(value => value.canvasItemId !== undefined
        ? value.artboardId === undefined && value.nodeId === undefined && value.artboardRevision === undefined
        : value.artboardId !== undefined, 'Context requires either canvasItemId alone or artboardId with optional nodeId; use task show for task-only context'), input);
    const manifest = await readTask(project, value.taskId);
    if (value.canvasItemId !== undefined) {
      const canvasItem = manifest.canvasItems?.find(item => item.id === value.canvasItemId);
      if (!canvasItem) throw new DesignCanvasError('CANVAS_ITEM_NOT_FOUND', 'Canvas item does not exist in the current manifest');
      const identity = { taskId: value.taskId, taskRevision: manifest.taskRevision, canvasItemId: canvasItem.id };
      if (value.taskRevision !== undefined && value.taskRevision !== manifest.taskRevision) throw new DesignCanvasError('STALE_TARGET', 'Canvas item revision is stale; re-read its current context', { retryable: true, details: identity });
      return { taskId: value.taskId, taskRevision: manifest.taskRevision, canvasItem };
    }
    const variant = manifest.variants.find(candidate => candidate.artboards.some(artboard => artboard.id === value.artboardId));
    const ref = variant?.artboards.find(artboard => artboard.id === value.artboardId);
    if (!ref || !variant) throw new DesignCanvasError('ARTBOARD_NOT_FOUND', 'Artboard does not exist in the current manifest');
    const artboard = ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await getObject(openTask(project, value.taskId), ref.object)).toString()));
    if (artboard.id !== value.artboardId || artboard.taskRevision > manifest.taskRevision) throw new DesignCanvasError('INVALID_ARTBOARD', 'Artboard does not match the current manifest');
    const identity = { taskId: value.taskId, variantId: variant.id, variantNumber: variant.number, artboardId: artboard.id, taskRevision: manifest.taskRevision, artboardRevision: artboard.artboardRevision };
    if ((value.taskRevision !== undefined && value.taskRevision !== manifest.taskRevision) || (value.artboardRevision !== undefined && value.artboardRevision !== artboard.artboardRevision)) throw new DesignCanvasError('STALE_TARGET', 'Annotation target revision is stale; re-read its current context', { retryable: true, details: { ...identity, ...(value.nodeId === undefined ? {} : { nodeId: value.nodeId }) } });
    if (value.nodeId === undefined) return { ...identity, artboard };
    const metadata = artboard.nodes.find(node => node.id === value.nodeId);
    const pages = artboard.projectData.pages;
    const page = Array.isArray(pages) ? pages[0] : undefined;
    const matches = locate(isRecord(page) ? page.component : undefined, value.nodeId);
    if (!metadata || matches.length === 0) throw new DesignCanvasError('NODE_NOT_FOUND', 'Node does not exist in this artboard', { details: { ...identity, nodeId: value.nodeId } });
    if (matches.length !== 1) throw new DesignCanvasError('AMBIGUOUS_TARGET', 'Node identity resolves to more than one component');
    const { component, parent } = matches[0]!;
    const children = Array.isArray(parent?.components) ? parent.components.filter(isRecord).filter(isRenderedElement) : [];
    const index = children.indexOf(component);
    const siblings = index < 0 ? [] : children.slice(Math.max(0, index - 1), index).concat(children.slice(index + 1, index + 2)).map(summary);
    return { ...identity, artboard: { id: artboard.id, name: artboard.name, semanticSlot: artboard.semanticSlot, width: artboard.width, height: artboard.height }, node: { metadata, component: renderedComponent(component) }, parent: parent ? summary(parent) : null, siblings };
  } },
};
