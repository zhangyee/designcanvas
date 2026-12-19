import { join } from 'node:path';
import { DesignCanvasError } from './errors.js';
import { atomicWrite } from './fsync.js';
import { withTaskLock } from './lock.js';
import { getObject } from './object-store.js';
import { isFsError, openTask, privateDirectory, readPrivateFile } from './paths.js';
import type { ProjectContext } from './project.js';
import { ArtboardDocumentV1Schema, UuidSchema } from './schema.js';
import type { ArtboardDocumentV1, JsonValue } from './schema.js';
import { componentHtml, escapeHtml, sanitizeDesignHtml, styleFromRecord, stylesheetFromProject } from './sanitize.js';
import type { DesignComponent } from './sanitize.js';
import { readTaskView } from './tasks.js';

export const projectionCsp = "default-src 'none'; img-src 'self' data: blob:; font-src 'self' data: blob:; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
function record(value: JsonValue | undefined): value is Record<string, JsonValue> { return !!value && typeof value === 'object' && !Array.isArray(value); }
export function projectArtboard(input: ArtboardDocumentV1): string {
  const document = ArtboardDocumentV1Schema.parse(input);
  const pages = document.projectData.pages;
  if (!Array.isArray(pages) || pages.length > 1) throw new DesignCanvasError('INVALID_PROJECT_DATA', 'A canonical artboard has at most one GrapesJS page');
  const page = pages[0];
  const raw = record(page) && page.component !== undefined ? componentHtml(page.component) : '';
  const fragment = sanitizeDesignHtml(raw);
  const seen = new Set<string>();
  const visit = (component: DesignComponent) => {
    if (component.type === 'textnode') return;
    const attrs = component.attributes ??= {};
    const id = attrs['data-dc-id'];
    if (component.type === 'wrapper' && id === undefined) { component.components?.forEach(visit); return; }
    if (!id || !UuidSchema.safeParse(id).success || seen.has(id.toLowerCase())) throw new DesignCanvasError('INVALID_NODE_ID', 'Projected nodes require unique stable UUIDs');
    seen.add(id.toLowerCase());
    const metadata = document.nodes.find(node => node.id === id);
    if (!metadata) throw new DesignCanvasError('INVALID_NODE_ID', 'Projected node is missing canonical metadata');
    if (metadata.locked) attrs['data-dc-locked'] = 'true'; else delete attrs['data-dc-locked'];
    if (metadata.hidden) attrs['data-dc-hidden'] = 'true'; else delete attrs['data-dc-hidden'];
    if (metadata.semanticRole) attrs['data-dc-role'] = metadata.semanticRole; else delete attrs['data-dc-role'];
    component.components?.forEach(visit);
  };
  if (fragment.wrapper) visit(fragment.wrapper); else fragment.components.forEach(visit);
  const html = fragment.components.map(component => componentHtml(component, true)).join('');
  const css = [stylesheetFromProject(document.projectData.styles), fragment.css, document.nodes.some(node => node.hidden) ? '[data-dc-hidden="true"]{display:none!important}' : ''].filter(Boolean).join('');
  const bodyAttrs: Record<string, string> = { ...fragment.wrapper?.attributes, 'data-dc-artboard-id': document.id, 'data-dc-artboard-revision': String(document.artboardRevision), 'data-dc-task-revision': String(document.taskRevision) };
  let wrapperStyle = styleFromRecord(fragment.wrapper?.style, fragment.wrapper?.dcStyleOrder);
  if (fragment.wrapper?.attributes?.['data-dc-hidden'] === 'true') wrapperStyle = `${wrapperStyle}${wrapperStyle ? ';' : ''}display:none!important`;
  if (wrapperStyle) bodyAttrs.style = wrapperStyle;
  const body = Object.entries(bodyAttrs).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, value]) => ` ${key}="${escapeHtml(value)}"`).join('');
  return `<!doctype html>\n<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${projectionCsp}"><title>${escapeHtml(document.name)}</title><style>html,body{margin:0;padding:0}body{width:${document.width}px;height:${document.height}px;overflow:hidden}\n${css}</style></head><body${body}>${html}</body></html>\n`;
}

/** Only this API may return a disk projection to serving/export consumers. Never trust cache metadata alone. */
export async function ensureArtboardProjection(project: ProjectContext, taskId: string, artboardId: string): Promise<string> {
  UuidSchema.parse(artboardId);
  return withTaskLock(project, taskId, async () => {
    const manifest = await readTaskView(project, taskId, 'none');
    const reference = manifest.variants.flatMap(variant => variant.artboards).find(artboard => artboard.id === artboardId);
    if (!reference) throw new DesignCanvasError('ARTBOARD_NOT_FOUND', 'Artboard does not exist in the current manifest');
    const task = openTask(project, taskId);
    if (manifest.readOnly) {
      // No regeneration or canonical parsing of future documents. Sanitize an
      // existing projection in memory, retaining its static viewport CSS.
      const cached = (await readPrivateFile(project, join(task.root, 'projections', `${artboardId}.dc.html`))).toString();
      const fragment = sanitizeDesignHtml(cached.replaceAll('data-dc-artboard-id', 'data-dc-readonly-artboard-id'));
      const wrapper = fragment.wrapper ?? { type: 'wrapper', components: fragment.components };
      return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(reference.name)}</title><style>${fragment.css}</style></head>${componentHtml(wrapper, true)}</html>`;
    }
    const document = ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await getObject(task, reference.object)).toString()));
    if (document.id !== artboardId || document.taskRevision > manifest.taskRevision) throw new DesignCanvasError('INVALID_ARTBOARD', 'Canonical artboard does not match the current manifest');
    const expected = projectArtboard(document);
    const path = join(task.root, 'projections', `${artboardId}.dc.html`);
    let cached: string | undefined;
    try { cached = (await readPrivateFile(project, path)).toString(); } catch (error) { if (!isFsError(error, 'ENOENT')) throw error; }
    if (cached !== expected) {
      await privateDirectory(project, join(task.root, 'projections'));
      await atomicWrite(project, path, Buffer.from(expected));
    }
    return expected;
  });
}
