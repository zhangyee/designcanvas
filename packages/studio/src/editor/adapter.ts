import type { ArtboardDocumentV1, JsonValue } from '@designcanvas/core';
import { componentHtml, sanitizeDesignHtml, stylesheetFromProject, isSafeResourceUrl } from '@designcanvas/core/design-content';
export type GrapesProjectData = Record<string, unknown>;
export interface AdapterMetadata { document: ArtboardDocumentV1; loadedProject: GrapesProjectData }
const clone = <T,>(value: T): T => structuredClone(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
function identity(value: unknown): unknown {
  if (!record(value)) return undefined;
  if (record(value.attributes)) return value.attributes['data-dc-id'];
  if (value.selectors !== undefined || value.selectorsAdd !== undefined) return JSON.stringify([value.selectors, value.selectorsAdd, value.state, value.mediaText, value.atRuleType]);
  return value.id;
}
function flatProject(input: GrapesProjectData): GrapesProjectData {
  const project = clone(input);
  if (Array.isArray(project.pages)) for (const page of project.pages) if (record(page) && Array.isArray(page.frames)) {
    const frame = page.frames[0];
    if (record(frame)) page.component = frame.component;
    delete page.frames;
    if (record(page.component) && page.component.type === 'wrapper' && !Array.isArray(page.component.components)) page.component.components = [];
  }
  function cleanComponent(component: unknown): void {
    if (!record(component)) return;
    // Grapes derives this attribute from its style map; it must not become another writable style value.
    if (record(component.attributes)) delete component.attributes.style;
    if (Array.isArray(component.components)) component.components.forEach(cleanComponent);
  }
  if (Array.isArray(project.pages)) for (const page of project.pages) if (record(page)) cleanComponent(page.component);
  return project;
}
/** Grapes requires a wrapper; the canonical projector also supports one element root. */
export function canonicalToGrapes(document: ArtboardDocumentV1): GrapesProjectData {
  const project = clone(document.projectData) as GrapesProjectData;
  if (Array.isArray(project.pages)) for (const page of project.pages) if (record(page)) {
    const safe = sanitizeDesignHtml(componentHtml(page.component as JsonValue));
    if (record(page.component) && page.component.type === 'wrapper') page.component = safe.wrapper ?? { type: 'wrapper', components: safe.components };
    else page.component = safe.components[0] ?? { type: 'wrapper', components: [] };
    page.id ??= document.id;
    delete page.frames;
    if (record(page.component) && page.component.type !== 'wrapper') page.component = { type: 'wrapper', components: [page.component] };
  }
  project.styles = stylesheetFromProject(project.styles);
  if (Array.isArray(project.assets)) project.assets = project.assets.filter(asset => record(asset) && typeof asset.src === 'string' && isSafeResourceUrl(asset.src));
  delete project.dataSources;
  delete project.symbols;
  return project;
}
/** Merge differences from the loaded editor, excluding its unchanged normalization defaults.
 * Arrays always follow current editor membership and order; identities carry metadata through moves.
 * This baseline exists only in the active editor's memory, never as a second persisted source.
 */
function edited(source: unknown, before: unknown, current: unknown): unknown {
  if (equal(before, current)) return clone(source);
  if (Array.isArray(before) && Array.isArray(current)) {
    if (!Array.isArray(source)) return clone(current);
    const original = Array.isArray(source) ? source : [];
    return current.map((item, index) => {
      const id = identity(item);
      const previousIndex = id === undefined ? index : before.findIndex(candidate => identity(candidate) === id);
      return previousIndex < 0 ? clone(item) : edited(original[previousIndex], before[previousIndex], item);
    });
  }
  if (record(before) && record(current)) {
    const original = record(source) ? source : {};
    const result = clone(original);
    for (const key of new Set([...Object.keys(before), ...Object.keys(current)])) {
      if (equal(before[key], current[key])) continue;
      if (!(key in current)) delete result[key];
      else result[key] = edited(original[key], before[key], current[key]);
    }
    return result;
  }
  return clone(current);
}
/** Legacy element.content is parsed into child components by Grapes. Adopt that one representation
 * in the merge source so old content cannot coexist with edited/deleted normalized text children.
 */
function normalizeSourceContent(component: unknown): void {
  if (!record(component) || component.type === 'textnode') return;
  if (typeof component.content === 'string') {
    const fragment = sanitizeDesignHtml(componentHtml({ ...component, components: [] } as JsonValue));
    const normalized = component.type === 'wrapper' ? fragment.wrapper : fragment.components[0];
    const children = normalized?.components ?? fragment.components;
    component.components = [...clone(children), ...(Array.isArray(component.components) ? component.components : [])];
    delete component.content;
  }
  if (Array.isArray(component.components)) component.components.forEach(normalizeSourceContent);
}
export function grapesToCanonical(data: GrapesProjectData, metadata: ArtboardDocumentV1 | AdapterMetadata): ArtboardDocumentV1 {
  const document = 'document' in metadata ? metadata.document : metadata;
  const before = 'document' in metadata ? metadata.loadedProject : canonicalToGrapes(document);
  const project = flatProject(data); const beforeProject = flatProject(before);
  const sourceProject = clone(document.projectData);
  // Rejected serialized rules never enter the loaded baseline. Keep its source membership aligned
  // so a valid sibling edit cannot inherit a stripped predecessor's syntax-bearing fields.
  if (Array.isArray(sourceProject.styles)) sourceProject.styles = sourceProject.styles.filter(rule => stylesheetFromProject([rule]) !== '');
  if (Array.isArray(sourceProject.pages)) for (const page of sourceProject.pages) if (record(page)) normalizeSourceContent(page.component);
  const sourcePages = sourceProject.pages;
  const currentPages = project.pages; const previousPages = beforeProject.pages;
  if (Array.isArray(sourcePages) && Array.isArray(currentPages) && Array.isArray(previousPages)) sourcePages.forEach((sourcePage, index) => {
    const page = currentPages[index]; const old = previousPages[index];
    if (record(sourcePage) && record(sourcePage.component) && sourcePage.component.type !== 'wrapper' && record(page) && record(page.component) && record(old) && record(old.component)) {
      const children = page.component.components; const previous = old.component.components;
      const properties = (component: Record<string, unknown>) => Object.fromEntries(Object.entries(component).filter(([key]) => key !== 'components'));
      const wrapperUnchanged = equal(properties(page.component), properties(old.component));
      if (wrapperUnchanged && Array.isArray(children) && children.length === 1 && Array.isArray(previous)) { page.component = children[0]; old.component = previous[0]; }
      else sourcePage.component = { type: 'wrapper', components: [sourcePage.component] };
    }
  });
  const result = clone(document);
  result.projectData = edited(sourceProject, beforeProject, project) as Record<string, JsonValue>;
  const nodes: ArtboardDocumentV1['nodes'] = []; const seen = new Set<string>();
  function visit(value: unknown): void {
    if (!record(value) || value.type === 'textnode') return;
    const id = record(value.attributes) ? value.attributes['data-dc-id'] : undefined;
    if (typeof id === 'string') {
      if (seen.has(id)) throw new Error('Duplicate DesignCanvas node identity');
      seen.add(id); nodes.push(clone(document.nodes.find(node => node.id === id) ?? { id, locked: false, hidden: false }));
    }
    if (Array.isArray(value.components)) value.components.forEach(visit);
  }
  if (Array.isArray(result.projectData.pages)) for (const page of result.projectData.pages) if (record(page)) visit(page.component);
  result.nodes = [...document.nodes.filter(node => seen.has(node.id)).map(clone), ...nodes.filter(node => !document.nodes.some(old => old.id === node.id))];
  result.interactions = result.interactions.filter(interaction => seen.has(interaction.triggerNodeId));
  return result;
}
