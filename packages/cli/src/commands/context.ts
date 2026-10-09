import { z } from 'zod';
import { ArtboardDocumentV1Schema, DesignCanvasError, getObject, openTask, readTask, UuidSchema } from '@designcanvas/core';
import type { JsonValue } from '@designcanvas/core';
import { parseInput } from '../io.js';
import { TaskInput } from './schema.js';
import type { Command } from './index.js';

type Component = Record<string, JsonValue>;
const isRecord = (value: JsonValue | undefined): value is Component => value !== undefined && value !== null && typeof value === 'object' && !Array.isArray(value);
function idOf(component: Component): string | undefined {
  const attrs = component.attributes;
  return isRecord(attrs) && typeof attrs['data-dc-id'] === 'string' ? attrs['data-dc-id'] : typeof component.id === 'string' ? component.id : undefined;
}
function summary(component: Component) {
  return { ...(idOf(component) ? { id: idOf(component) } : {}), ...(typeof component.tagName === 'string' ? { tagName: component.tagName } : {}), ...(typeof component.type === 'string' ? { type: component.type } : {}) };
}
function locate(value: JsonValue, nodeId: string, parent?: Component, found: { component: Component; parent?: Component }[] = []) {
  if (Array.isArray(value)) { for (const child of value) locate(child, nodeId, parent, found); }
  else if (isRecord(value)) {
    if (idOf(value) === nodeId) found.push({ component: value, ...(parent === undefined ? {} : { parent }) });
    for (const [key, child] of Object.entries(value)) locate(child, nodeId, key === 'components' ? value : parent, found);
  }
  return found;
}

export const contextCommands: Record<string, Command> = {
  context: { async execute(project, input) {
    const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
    const value = parseInput(TaskInput.extend({ artboardId: UuidSchema, nodeId: UuidSchema.optional(), taskRevision: revision.optional(), artboardRevision: revision.optional() }), input);
    const manifest = await readTask(project, value.taskId);
    const variant = manifest.variants.find(candidate => candidate.artboards.some(artboard => artboard.id === value.artboardId));
    const ref = variant?.artboards.find(artboard => artboard.id === value.artboardId);
    if (!ref || !variant) throw new DesignCanvasError('ARTBOARD_NOT_FOUND', 'Artboard does not exist in the current manifest');
    const artboard = ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await getObject(openTask(project, value.taskId), ref.object)).toString()));
    if (artboard.id !== value.artboardId || artboard.taskRevision > manifest.taskRevision) throw new DesignCanvasError('INVALID_ARTBOARD', 'Artboard does not match the current manifest');
    const identity = { taskId: value.taskId, variantId: variant.id, variantNumber: variant.number, artboardId: artboard.id, taskRevision: manifest.taskRevision, artboardRevision: artboard.artboardRevision };
    if ((value.taskRevision !== undefined && value.taskRevision !== manifest.taskRevision) || (value.artboardRevision !== undefined && value.artboardRevision !== artboard.artboardRevision)) throw new DesignCanvasError('STALE_TARGET', 'Annotation target revision is stale; re-read its current context', { retryable: true, details: { ...identity, ...(value.nodeId === undefined ? {} : { nodeId: value.nodeId }) } });
    if (value.nodeId === undefined) return { ...identity, artboard };
    const metadata = artboard.nodes.find(node => node.id === value.nodeId);
    const matches = locate(artboard.projectData, value.nodeId);
    if (!metadata || matches.length === 0) throw new DesignCanvasError('NODE_NOT_FOUND', 'Node does not exist in this artboard', { details: { ...identity, nodeId: value.nodeId } });
    if (matches.length !== 1) throw new DesignCanvasError('AMBIGUOUS_TARGET', 'Node identity resolves to more than one component');
    const { component, parent } = matches[0]!;
    const children = Array.isArray(parent?.components) ? parent.components.filter(isRecord).filter(child => child.type !== 'textnode') : [];
    const index = children.indexOf(component);
    const siblings = index < 0 ? [] : children.slice(Math.max(0, index - 1), index).concat(children.slice(index + 1, index + 2)).map(summary);
    return { ...identity, artboard: { id: artboard.id, name: artboard.name, semanticSlot: artboard.semanticSlot, width: artboard.width, height: artboard.height }, node: { metadata, component }, parent: parent ? summary(parent) : null, siblings };
  } },
};
