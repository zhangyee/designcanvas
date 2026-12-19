import type { ArtboardDocumentV1, JsonValue } from '@designcanvas/core';
import { componentHtml, sanitizeDesignHtml, stylesheetFromProject, isSafeResourceUrl } from '@designcanvas/core/design-content';
export type GrapesProjectData = Record<string, unknown>;
export interface AdapterMetadata {
  document: ArtboardDocumentV1;
  loadedProject: GrapesProjectData;
  /** Active-session source correspondence: parser-expanded semantic rules, disambiguated by live CSS model identity. */
  styleSources?: Record<string, unknown>;
}
/** Transport-only identity for a live CSS model; never written into canonical project data. */
export const sessionRuleIdentity = 'dcSessionRuleId';
const clone = <T,>(value: T): T => structuredClone(value);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const equal = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
function identity(value: unknown): unknown {
  if (!record(value)) return undefined;
  if (typeof value[sessionRuleIdentity] === 'string') return value[sessionRuleIdentity];
  if (record(value.attributes)) return value.attributes['data-dc-id'];
  if (value.selectors !== undefined || value.selectorsAdd !== undefined) return JSON.stringify([value.selectors, value.selectorsAdd, value.state, value.mediaText, value.atRuleType]);
  return value.id;
}
function semanticRuleIdentity(rule: unknown): string | undefined {
  if (!record(rule)) return undefined;
  return JSON.stringify([rule.selectors, rule.selectorsAdd, rule.state, rule.mediaText, rule.atRuleType]);
}
export function captureAdapterMetadata(document: ArtboardDocumentV1, loadedProject: GrapesProjectData, parseCss: (css: string) => unknown[]): AdapterMetadata {
  const styleSources: Record<string, unknown> = {};
  const expandedSources = new Map<string, unknown[]>();
  if (Array.isArray(document.projectData.styles)) for (const source of document.projectData.styles) {
    const css = stylesheetFromProject([source]);
    if (!css || !record(source)) continue;
    const expanded = parseCss(css);
    for (const rule of expanded) {
      const key = semanticRuleIdentity(rule);
      if (typeof key !== 'string' || !record(rule)) continue;
      const canonicalRule = clone(source);
      if (expanded.length > 1) {
        // One source selector list becomes independent editable rules. Each source copy now owns
        // exactly the corresponding parser-produced selector/state/media/at-rule, with original order metadata.
        for (const field of ['selectors', 'selectorsAdd', 'state', 'mediaText', 'atRuleType']) {
          if (field in rule) canonicalRule[field] = clone(rule[field]) as JsonValue;
          else delete canonicalRule[field];
        }
      }
      const sources = expandedSources.get(key) ?? [];
      sources.push(canonicalRule); expandedSources.set(key, sources);
    }
  }
  if (Array.isArray(loadedProject.styles)) for (const rule of loadedProject.styles) {
    const semanticKey = semanticRuleIdentity(rule); const key = identity(rule);
    if (semanticKey === undefined || typeof key !== 'string') continue;
    // Identical semantic selectors can appear repeatedly in a cascade. Pair their load occurrences
    // once, then retain live model identity so subsequent deletes/reorders cannot shift correspondence.
    const source = expandedSources.get(semanticKey)?.shift();
    if (source !== undefined) styleSources[key] = source;
  }
  return { document: clone(document), loadedProject: clone(loadedProject), styleSources };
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
function svgComponentType(tagName: string, namespaceURI: string): string | undefined {
  if (namespaceURI !== 'http://www.w3.org/2000/svg') return undefined;
  // Loading object descriptors bypasses Grapes' HTML parser, which normally selects its SVG views.
  return tagName === 'svg' ? 'svg' : 'svg-in';
}
/** Grapes requires a wrapper; the canonical projector also supports one element root. */
export function canonicalToGrapes(document: ArtboardDocumentV1): GrapesProjectData {
  const project = clone(document.projectData) as GrapesProjectData;
  if (Array.isArray(project.pages)) for (const page of project.pages) if (record(page)) {
    const safe = sanitizeDesignHtml(componentHtml(page.component as JsonValue), svgComponentType);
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
  if ('document' in metadata && metadata.styleSources && Array.isArray(sourceProject.styles) && Array.isArray(beforeProject.styles) && !equal(beforeProject.styles, project.styles)) {
    const sources = metadata.styleSources;
    // Align only the active edit representation with the parser's expansion. No-op serialization
    // retains the original grouped source bytes; edits/deletions/reorders match semantic identity.
    sourceProject.styles = beforeProject.styles.map(rule => {
      const key = identity(rule);
      return clone(typeof key === 'string' && key in sources ? sources[key] : rule) as JsonValue;
    });
  }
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
  if (Array.isArray(result.projectData.styles)) for (const rule of result.projectData.styles) if (record(rule)) delete rule[sessionRuleIdentity];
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
