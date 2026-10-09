import { randomUUID } from 'node:crypto';
import { generate, ident, parse, walk } from 'css-tree';
import { DesignCanvasError } from './errors.js';
import { sanitizeDesignHtml } from './sanitize.js';
import type { DesignComponent } from './sanitize.js';
import { ArtboardDocumentV1Schema, UuidSchema } from './schema.js';
import type { ArtboardDocumentV1, JsonValue } from './schema.js';

export interface ImportArtboardHtmlInput {
  html: string; id?: string; name: string; semanticSlot: string; width: number; height: number;
  taskRevision?: number; artboardRevision?: number; mode?: 'replace' | 'copy';
}
export function importArtboardHtml(input: ImportArtboardHtmlInput): ArtboardDocumentV1 {
  const fragment = sanitizeDesignHtml(input.html);
  const nodes: ArtboardDocumentV1['nodes'] = [];
  const seen = new Set<string>();
  const copies = new Map<string, string>();
  const visit = (component: DesignComponent) => {
    if (component.type === 'textnode') return;
    const attrs = component.attributes ??= {};
    const previous = attrs['data-dc-id'];
    if (component.type === 'wrapper' && previous === undefined) { component.components?.forEach(visit); return; }
    if (previous !== undefined && (!UuidSchema.safeParse(previous).success || seen.has(previous.toLowerCase()))) throw new DesignCanvasError('INVALID_NODE_ID', 'Imported node IDs must be unique UUIDs');
    if (previous) seen.add(previous.toLowerCase());
    const id = previous !== undefined && input.mode !== 'copy' ? previous : randomUUID();
    if (previous && input.mode === 'copy') copies.set(previous, id);
    attrs['data-dc-id'] = id;
    const role = attrs['data-dc-role'];
    nodes.push({ id, locked: attrs['data-dc-locked'] === 'true', hidden: attrs['data-dc-hidden'] === 'true', ...(role ? { semanticRole: role } : {}) });
    delete attrs['data-dc-locked']; delete attrs['data-dc-hidden']; delete attrs['data-dc-role'];
    component.components?.forEach(visit);
  };
  const wrapper = fragment.wrapper ?? { type: 'wrapper', components: fragment.components };
  visit(wrapper);
  if (copies.size && fragment.css) {
    const ast = parse(fragment.css, { parseCustomProperty: true });
    walk(ast, node => {
      if (node.type !== 'AttributeSelector' || ident.decode(node.name.name).toLowerCase() !== 'data-dc-id' || !node.value) return;
      const previous = node.value.type === 'String' ? node.value.value : node.value.name;
      if (copies.has(previous)) node.value = { type: 'String', value: copies.get(previous)! };
    });
    fragment.css = generate(ast);
  }
  return ArtboardDocumentV1Schema.parse({
    schemaVersion: 1, id: input.mode === 'copy' ? randomUUID() : input.id ?? randomUUID(),
    taskRevision: input.taskRevision ?? 0, artboardRevision: input.artboardRevision ?? 0,
    name: input.name, semanticSlot: input.semanticSlot, width: input.width, height: input.height,
    projectData: { pages: [{ component: wrapper }], styles: fragment.css } as unknown as Record<string, JsonValue>,
    nodes, interactions: [],
  });
}
