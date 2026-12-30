import { parse } from 'parse5';
import type { DefaultTreeAdapterMap } from 'parse5';
import { clone as cloneCss, generate, ident, parse as parseCss, walk } from 'css-tree';
import type { CssNode, List, ListItem } from 'css-tree';
import type { JsonValue } from './schema.js';
import { DesignCanvasError } from './errors.js';

export interface DesignComponent {
  type?: string;
  tagName?: string;
  attributes?: Record<string, string>;
  style?: Record<string, string | string[]>;
  /** Ordering only; values remain solely in the GrapesJS style map. */
  dcStyleOrder?: string[];
  classes?: (string | { name: string })[];
  src?: string;
  content?: string;
  components?: DesignComponent[];
}
export interface SanitizedFragment { components: DesignComponent[]; css: string; wrapper?: DesignComponent }
const tags = new Set('a abbr address article aside b bdi bdo blockquote br button caption cite code col colgroup dd del details dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i img input kbd label legend li main mark nav ol optgroup option p picture pre progress q rp rt ruby s samp section select small span strong sub summary sup table tbody td textarea tfoot th thead time tr u ul var wbr svg g path rect circle ellipse line polyline polygon text tspan defs linearGradient radialGradient stop clipPath mask pattern symbol title desc'.split(' '));
const attributes = new Set('id class title role lang dir tabindex width height alt disabled checked selected readonly multiple type value placeholder for colspan rowspan scope datetime open viewBox preserveAspectRatio d x y x1 y1 x2 y2 cx cy r rx ry points fill fill-opacity fill-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-opacity opacity transform offset stop-color stop-opacity gradientUnits gradientTransform clip-path mask xmlns'.split(' '));
const voidTags = new Set('br col hr img input wbr'.split(' '));
export const escapeHtml = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
export function isDesignTag(tag: string): boolean { return tags.has(tag); }

/** A resource cannot select an arbitrary project path or an authenticated API route. */
export function isSafeResourceUrl(input: string): boolean {
  if (/^\/assets\/[a-f0-9]{64}$/.test(input)) return true;
  if (/^(?:data|blob):/i.test(input.trim().replace(/[\t\r\n]/g, ''))) throw new DesignCanvasError('UNIMPORTED_RESOURCE', 'Import binary resources as validated local assets before using them');
  return false;
}
const decoded = (input: string) => ident.decode(input).toLowerCase();
function safeCssTree(ast: CssNode): boolean {
  let safe = true;
  walk(ast, node => {
    if (node.type === 'Raw') safe = false;
    if (node.type === 'Url' && !isSafeResourceUrl(node.value) && !/^#[\w-]+$/.test(node.value)) safe = false;
    if (node.type === 'Function' && ['url', 'image-set', '-webkit-image-set', 'image', 'src'].includes(decoded(node.name))) walk(node, child => { if (child.type === 'String') isSafeResourceUrl(child.value); });
    if (node.type === 'Function' && ['expression', 'url', 'image-set', '-webkit-image-set', 'image', 'src', 'paint', 'element', '-moz-element', 'attr'].includes(decoded(node.name))) safe = false;
    if (node.type === 'Declaration' && ['behavior', '-moz-binding'].includes(decoded(node.property))) safe = false;
  });
  return safe;
}
export function sanitizeDesignCss(input: string, context: 'stylesheet' | 'declarationList' = 'stylesheet'): string {
  let ast: CssNode;
  try { ast = parseCss(input, { context, parseCustomProperty: true }); } catch { return ''; }
  walk(ast, {
    enter(node: CssNode, item: ListItem<CssNode>, list: List<CssNode>) {
      if (node.type === 'Atrule' && (!['media', 'supports', 'container', 'layer', 'scope', 'font-face', 'starting-style'].includes(decoded(node.name)) || (node.prelude && !safeCssTree(node.prelude)))) {
        if (item && list) list.remove(item);
        return walk.skip;
      }
      if ((node.type === 'Declaration' && !safeCssTree(node)) || node.type === 'Raw') {
        if (item && list) list.remove(item);
        return walk.skip;
      }
    },
  });
  // A style element is HTML raw text; CSS strings must never close it.
  return generate(ast).replaceAll('<', '\\3c ');
}

export interface CssDeclaration {
  property: string;
  value: string;
  important: boolean;
}

/** Tag selected declaration blocks in sanitized CSS so a consumer can match them after CSSOM parsing. */
export function markCssDeclarationBlocks(
  input: string,
  prefix: string,
  shouldMark: (declarations: CssDeclaration[]) => boolean,
): { css: string; blocks: Map<string, CssDeclaration[]> } {
  const ast = parseCss(input, { parseCustomProperty: true });
  const blocks = new Map<string, CssDeclaration[]>();
  walk(ast, {
    visit: 'Block',
    enter(block) {
      const declarations: CssDeclaration[] = [];
      for (const node of block.children) {
        // The CSSOM exposes declarations following a nested rule as a separate CSSNestedDeclarations rule.
        if (node.type === 'Rule' || node.type === 'Atrule') break;
        if (node.type !== 'Declaration') continue;
        const property = ident.decode(node.property);
        declarations.push({
          property: ident.encode(property.startsWith('--') ? property : property.toLowerCase()),
          value: generate(node.value),
          important: !!node.important,
        });
      }
      if (!shouldMark(declarations)) return;
      const marker = `${prefix}${blocks.size}`;
      blocks.set(marker, declarations);
      block.children.prependData({ type: 'Declaration', property: marker, value: { type: 'Raw', value: '1' }, important: false });
    },
  });
  const css = blocks.size > 0 ? generate(ast).replaceAll('<', '\\3c ') : input;
  return { css, blocks };
}

/** Copy a stylesheet without retaining selector identities or leaking rules to
 * unrelated destination nodes. Media/state rules and font dependencies survive. */
export interface CopiedSelectorIdentity { before: { id?: string; class?: string }; after: { id?: string; class?: string }; stableId?: string }
export const inheritedProperties = new Set('color cursor direction visibility quotes font font-family font-size font-size-adjust font-stretch font-style font-variant font-weight font-feature-settings font-kerning font-language-override font-optical-sizing font-synthesis font-variation-settings line-height letter-spacing word-spacing text-align text-indent text-transform text-shadow text-rendering white-space white-space-collapse word-break overflow-wrap word-wrap hyphens tab-size list-style list-style-type list-style-position list-style-image fill fill-opacity fill-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray stroke-dashoffset stroke-opacity'.split(' '));
/** A read-only DOM mirror asks the browser to cascade private aliases of the
 * authored inherited values. Unlike resolved RGB, these retain currentColor.
 * Freeze source matches, not specificity/order/layers, so mirror focus or added
 * probe attributes cannot change which source declarations participate. */
export function inheritanceProbeCss(input: string, prefix: string, attribute: string, matches: (selector: string) => string[], accepts: (property: string, value: string) => boolean = () => true): string {
  const ast = parseCss(sanitizeDesignCss(input));
  walk(ast, (node, item, list) => {
    if (node.type !== 'Rule' || node.prelude.type !== 'SelectorList' || !item || !list) return;
    node.prelude.children.forEach(selector => {
      for (const token of matches(generate(selector))) {
        const rule = cloneCss(node); if (rule.type !== 'Rule') continue;
        const frozen = parseCss(`:is(${generate(selector)}:not(*),:where([${attribute}="${token}"]))`, { context: 'selectorList' });
        if (frozen.type !== 'SelectorList') continue; rule.prelude = frozen;
        rule.block.children.forEach((declaration, declarationItem) => {
          if (declaration.type !== 'Declaration') return;
          const property = ident.decode(declaration.property).toLowerCase(); if (!inheritedProperties.has(property)) return;
          // Custom aliases accept arbitrary tokens; the real property does not.
          // Ask the source browser before letting an invalid fallback win an alias.
          if (!accepts(property, generate(declaration.value))) return;
          const alias = cloneCss(declaration); if (alias.type !== 'Declaration') return;
          alias.property = prefix + property; rule.block.children.insertData(alias, declarationItem);
          const owner = cloneCss(alias); if (owner.type !== 'Declaration') return;
          owner.property = prefix + 'owner-' + property;
          const value = generate(declaration.value).toLowerCase(); const ownerValue = parseCss(['inherit', 'unset', 'revert', 'revert-layer'].includes(value) ? value : token, { context: 'value' });
          if (ownerValue.type !== 'Value') return; owner.value = ownerValue;
          rule.block.children.insertData(owner, declarationItem);
        });
        list.insertData(rule, item);
      }
    });
    list.remove(item); return walk.skip;
  });
  return generate(ast);
}
/** Preserve semantic color references, resolving their already-computed
 * font-relative lengths at the declaration's source, not at a new child. */
export function inheritedSemanticValue(value: string, fontSize: number, rootFontSize: number): string | undefined {
  const ast = parseCss(sanitizeDesignCss(`x:${value}`, 'declarationList'), { context: 'declarationList' });
  let semantic = false;
  walk(ast, node => {
    if (node.type === 'Identifier' && ident.decode(node.name).toLowerCase() === 'currentcolor') semantic = true;
    if (node.type === 'Dimension' && ['em', 'rem'].includes(node.unit.toLowerCase())) { node.value = String(Number(node.value) * (node.unit.toLowerCase() === 'em' ? fontSize : rootFontSize)); node.unit = 'px'; }
  });
  if (!semantic || ast.type !== 'DeclarationList') return;
  const declaration = ast.children.first; return declaration?.type === 'Declaration' ? generate(declaration.value) : undefined;
}
/** A copied root no longer has its source parent/root font context. Resolve only
 * those external units; descendants' em/% relationships stay native and live. */
function variableValue(value: string, variables: Record<string, string>, seen = new Set<string>()): string | undefined {
  let ast: CssNode;
  try { ast = parseCss(value, { context: 'value', parseCustomProperty: true }); } catch { return; }
  let valid = true;
  walk(ast, (node, item, list) => {
    if (node.type !== 'Function' || decoded(node.name) !== 'var' || !item || !list) return;
    const parts = node.children.toArray(); const name = parts[0];
    if (name?.type !== 'Identifier') { valid = false; return walk.skip; }
    const key = ident.decode(name.name); const next = new Set(seen).add(key);
    const supplied = !seen.has(key) && seen.size < 128 && variables[key]?.trim() ? variableValue(variables[key]!, variables, next) : undefined;
    const fallback = parts.findIndex(part => part.type === 'Operator' && part.value === ',');
    const resolved = supplied ?? (fallback >= 0 ? variableValue(parts.slice(fallback + 1).map(part => generate(part)).join(''), variables, next) : undefined);
    if (resolved === undefined) { valid = false; return walk.skip; }
    const replacement = parseCss(resolved, { context: 'value', parseCustomProperty: true });
    if (replacement.type === 'Value') list.replace(item, replacement.children);
    return walk.skip;
  });
  return valid ? generate(ast) : undefined;
}
export function copyRelativeValue(property: string, value: string, rootFontSize: number, boundary?: Record<string, string>, variables: Record<string, string> = boundary ?? {}): string {
  if (boundary && inheritedProperties.has(property) && (['inherit', 'unset'].includes(value.toLowerCase()) || (property === 'color' && value.toLowerCase() === 'currentcolor'))) return boundary[property] ?? value;
  // Resolve only consumers that actually depend on the discarded parent/root
  // font context. Other variables and internal em/% inheritance stay live.
  let ast = parseCss(value, { context: 'value', parseCustomProperty: true });
  if (boundary && property === 'font-size') {
    const resolved = variableValue(value, variables);
    if (resolved !== undefined) {
      const candidate = parseCss(resolved, { context: 'value', parseCustomProperty: true }); let external = false;
      // rem tokens in copied custom-property declarations/defaults are already
      // normalized. Keep their var() consumers live instead of freezing them.
      walk(candidate, node => { if (node.type === 'Dimension' && node.unit.toLowerCase() === 'em' || node.type === 'Percentage') external = true; });
      if (external) ast = candidate;
    }
  }
  walk(ast, (node, item, list) => {
    if (node.type === 'Dimension' && node.unit.toLowerCase() === 'rem') { node.value = String(Number(node.value) * rootFontSize); node.unit = 'px'; }
    else if (boundary && property === 'font-size') {
      const fontSize = parseFloat(boundary['font-size'] ?? ''); if (!Number.isFinite(fontSize)) return;
      if (node.type === 'Dimension' && node.unit.toLowerCase() === 'em') { node.value = String(Number(node.value) * fontSize); node.unit = 'px'; }
      if (node.type === 'Percentage' && item && list) list.replace(item, { prev: null, next: null, data: { type: 'Dimension', value: String(Number(node.value) * fontSize / 100), unit: 'px' } });
    }
  });
  return generate(ast);
}
export function copyRelativeCss(input: string, rootFontSize: number, boundaries: Record<string, Record<string, string>>, expandFont: (value: string) => Record<string, string>, variables: Record<string, Record<string, string>> = boundaries): string {
  const ast = parseCss(sanitizeDesignCss(input), { parseCustomProperty: true });
  walk(ast, node => { if (node.type === 'Dimension' && node.unit.toLowerCase() === 'rem') { node.value = String(Number(node.value) * rootFontSize); node.unit = 'px'; } });
  const generated = new WeakSet<CssNode>();
  walk(ast, (node, item, list) => {
    if (node.type !== 'Rule' || node.prelude.type !== 'SelectorList' || !item || !list) return;
    if (generated.has(node)) return walk.skip;
    for (const [id, boundary] of Object.entries(boundaries)) {
      const rule = cloneCss(node); if (rule.type !== 'Rule' || rule.prelude.type !== 'SelectorList') continue;
      let changed = false;
      const declarations = rule.block.children.toArray(); rule.block.children.clear();
      for (const declaration of declarations) {
        if (declaration.type !== 'Declaration') continue;
        const previous = generate(declaration.value); const property = ident.decode(declaration.property).toLowerCase();
        if (!inheritedProperties.has(property)) continue;
        const expanded = property === 'font' ? Object.entries(expandFont(previous)) : [];
        for (const [name, value] of expanded.length ? expanded : [[property, previous]]) {
          const resolved = copyRelativeValue(name!, value!, rootFontSize, boundary, variables[id]);
          if (resolved !== value) changed = true;
          const parsed = parseCss(resolved, { context: 'value' }); if (parsed.type !== 'Value') continue;
          const adjusted = cloneCss(declaration); if (adjusted.type !== 'Declaration') continue;
          adjusted.property = name!; adjusted.value = parsed; rule.block.children.appendData(adjusted);
        }
      }
      // Keep unchanged later declarations too: they may override an earlier
      // relative/inherit declaration within this very same rule.
      if (!changed || rule.block.children.isEmpty) continue;
      rule.prelude.children = rule.prelude.children.filter(selector => { let pseudoElement = false; walk(selector, part => { if (part.type === 'PseudoElementSelector') pseudoElement = true; }); return !pseudoElement; });
      if (rule.prelude.children.isEmpty) continue;
      rule.prelude.children.forEach(selector => { if (selector.type === 'Selector') { const guard = parseCss(`:where([data-dc-id="${id}"])`, { context: 'selector' }); if (guard.type === 'Selector' && guard.children.first) selector.children.appendData(guard.children.first); } });
      generated.add(rule); if (item.next) list.insertData(rule, item.next); else list.appendData(rule);
    }
    return walk.skip;
  });
  return generate(ast);
}
/** Retain the rule's specificity, order and media while anchoring source-matched
 * external context to copied subjects. Subject interactive states remain live. */
export function materializeContextCss(input: string, matches: (selector: string) => string[]): string {
  const ast = parseCss(sanitizeDesignCss(input));
  const states = new Set('hover active focus focus-visible focus-within checked indeterminate disabled enabled valid invalid in-range out-of-range required optional read-only read-write placeholder-shown autofill user-valid user-invalid target target-within open modal fullscreen picture-in-picture'.split(' '));
  type Condition = boolean | string;
  const cache = new Map<string, Set<string>>();
  const matching = (selector: string) => { let result = cache.get(selector); if (!result) { result = new Set(matches(selector)); cache.set(selector, result); } return result; };
  const any = (conditions: Condition[]): Condition => conditions.includes(true) ? true : conditions.some(value => typeof value === 'string') ? `:is(${conditions.filter(value => typeof value === 'string').join(',')})` : false;
  // Partially evaluate selectors for one source subject. Combinator prefixes
  // describe existing ancestors/siblings; only the rightmost subject remains
  // dynamic. Functional selector lists recursively preserve boolean semantics.
  const condition = (selector: CssNode, id: string): Condition => {
    if (selector.type !== 'Selector') return false;
    const parts = selector.children.toArray(); const last = parts.findLastIndex(part => part.type === 'Combinator');
    if (last >= 0) {
      const context = cloneCss(selector);
      if (context.type !== 'Selector') return false;
      let index = 0; context.children = context.children.filter(() => index++ <= last); context.children.appendData({ type: 'TypeSelector', name: '*' });
      if (!matching(generate(context)).has(id)) return false;
    }
    const residual: string[] = [];
    for (const part of parts.slice(last + 1)) {
      let value: Condition;
      if (part.type === 'PseudoClassSelector' && states.has(part.name.toLowerCase())) value = generate(part);
      else if (part.type === 'PseudoClassSelector' && ['is', 'where', 'not'].includes(part.name.toLowerCase()) && part.children) {
        const branches = part.children.toArray().flatMap(child => child.type === 'SelectorList' ? child.children.toArray() : []);
        const selected = any(branches.map(branch => condition(branch, id)));
        value = part.name.toLowerCase() === 'not' ? typeof selected === 'boolean' ? !selected : `:not(${selected})` : selected;
      } else value = matching(generate(part)).has(id);
      if (value === false) return false;
      if (typeof value === 'string') residual.push(value);
    }
    return residual.length ? residual.join('') : true;
  };
  const subjects = [...matching('*')];
  walk(ast, node => {
    if (node.type !== 'Rule' || node.prelude.type !== 'SelectorList') return;
    node.prelude.children.forEach(selector => {
      if (selector.type !== 'Selector') return;
      const targets = subjects.flatMap(id => { const residual = condition(selector, id); return residual === false ? [] : [`:where([data-dc-id="${id}"]${residual === true ? '' : residual})`]; });
      if (!targets.length) return;
      // Zero-specificity anchored branches leave the original selector's exact
      // specificity intact, including :where() and nested :not()/selector lists.
      const anchored = parseCss(`:is(${generate(selector)},${targets.join(',')})`, { context: 'selector' });
      if (anchored.type === 'Selector') selector.children = anchored.children;
    });
    return walk.skip;
  });
  return generate(ast);
}
export function remapDesignCss(input: string, ids: Record<string, string>, classes: Record<string, string>, stableIds: Record<string, string>, scoped = true, roots = Object.values(stableIds), identities: CopiedSelectorIdentity[] = [], computedDefaults = false): string {
  const ast = parseCss(sanitizeDesignCss(input));
  const boundary = identities.map(identity => identity.stableId ? `[data-dc-id="${identity.stableId}"]` : identity.after.id ? `[id=${JSON.stringify(identity.after.id)}]` : `[class=${JSON.stringify(identity.after.class ?? '')}]`).join(',');
  const preserveOutside = (node: CssNode, selectors: string[], item: ListItem<CssNode>, list: List<CssNode>) => {
    const outside = boundary ? `:not(:where(${boundary}))${generate(node)}` : generate(node);
    const replacement = parseCss(`:is(${outside},${[...new Set(selectors)].join(',')})`, { context: 'selector' });
    if (replacement.type === 'Selector' && replacement.children.first) list.replace(item, { prev: null, next: null, data: replacement.children.first });
  };
  walk(ast, (node, item, list) => {
    if ((node.type === 'IdSelector' || node.type === 'ClassSelector') && item && list) {
      const mapped = (node.type === 'IdSelector' ? ids : classes)[ident.decode(node.name)];
      if (mapped) {
        if (scoped) preserveOutside(node, [`${node.type === 'IdSelector' ? '#' : '.'}${ident.encode(mapped)}`], item, list);
        else node.name = ident.encode(mapped);
        return walk.skip;
      }
    }
    if (node.type === 'AttributeSelector' && node.value && (node.value.type === 'String' || node.value.type === 'Identifier')) {
      const previous = node.value.type === 'String' ? node.value.value : ident.decode(node.value.name);
      const attribute = ident.decode(node.name.name).toLowerCase();
      if ((attribute === 'class' || attribute === 'id') && identities.length && item && list) {
        const fold = (value: string) => node.flags?.toLowerCase() === 'i' ? value.replace(/[A-Z]/g, letter => letter.toLowerCase()) : value;
        const matches = (value: string | undefined) => {
          if (value === undefined) return false; const actual = fold(value); const wanted = fold(previous);
          switch (node.matcher) {
            case '=': return actual === wanted;
            case '~=': return !!wanted && !/[\t\n\f\r ]/.test(wanted) && actual.split(/[\t\n\f\r ]+/).includes(wanted);
            case '|=': return actual === wanted || actual.startsWith(`${wanted}-`);
            case '^=': return !!wanted && actual.startsWith(wanted);
            case '$=': return !!wanted && actual.endsWith(wanted);
            case '*=': return !!wanted && actual.includes(wanted);
            default: return false;
          }
        };
        const selectors = identities.filter(identity => matches(identity.before[attribute])).map(identity => identity.stableId ? `[data-dc-id="${identity.stableId}"]` : identity.after.id ? `[id=${JSON.stringify(identity.after.id)}]` : `[class=${JSON.stringify(identity.after.class ?? '')}]`);
        if (selectors.length) preserveOutside(node, selectors, item, list);
        return walk.skip;
      }
      const mapped = node.name.name === 'data-dc-id' ? stableIds[previous] : node.name.name === 'id' ? ids[previous] : undefined;
      if (mapped) node.value = { type: 'String', value: mapped };
    }
    if (node.type === 'Url' && node.value.startsWith('#') && ids[node.value.slice(1)]) node.value = `#${ids[node.value.slice(1)]}`;
  });
  const scope = Object.values(stableIds).map(id => `[data-dc-id="${id}"]`).join(',');
  if (scoped && scope) walk(ast, (node, item, list) => {
    if (node.type !== 'Rule' || node.prelude.type !== 'SelectorList') return;
    const isRoot = (selector: CssNode) => [':root', 'html', 'body', 'html body'].includes(generate(selector));
    if (node.prelude.children.some(isRoot) && item && list) {
      // Split mixed `body,.card` lists so filtering document defaults never
      // discards an explicit .card layout rule or copies body layout onto it.
      const inherited = cloneCss(node);
      if (inherited.type !== 'Rule') return;
      inherited.block.children = inherited.block.children.filter(declaration => declaration.type === 'Declaration' && (declaration.property.startsWith('--') || inheritedProperties.has(declaration.property.toLowerCase())));
      const inheritedSelector = parseCss(`:where(${roots.map(id => `[data-dc-id="${id}"]`).join(',')})`, { context: 'selectorList' });
      if (inheritedSelector.type !== 'SelectorList') return;
      inherited.prelude = inheritedSelector;
      if (!computedDefaults && roots.length && !inherited.block.children.isEmpty) list.insertData(inherited, item);
      node.prelude.children = node.prelude.children.filter(selector => !isRoot(selector));
      if (node.prelude.children.isEmpty) { list.remove(item); return walk.skip; }
    }
    node.prelude.children.forEach(selector => {
      if (selector.type !== 'Selector') return;
      const parsed = parseCss(`:where(${scope})`, { context: 'selector' });
      if (parsed.type !== 'Selector' || !parsed.children.first) return;
      let before: ListItem<CssNode> | undefined;
      selector.children.forEach((part, item) => { if (part.type === 'PseudoElementSelector' && !before) before = item; });
      if (before) selector.children.insertData(parsed.children.first, before); else selector.children.appendData(parsed.children.first);
    });
  });
  return generate(ast);
}
export function styleFromRecord(input: unknown, order?: string[]): string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return '';
  const entries = Object.entries(input);
  // CSS declaration order is semantic, including aliases/logical properties and future shorthands.
  // Explicit ordering survives map-key normalization; legacy maps keep their insertion order.
  const consumed = new Map<string, number>();
  const ordered: [string, unknown][] = [];
  const values = input as Record<string, unknown>;
  for (const property of order ?? []) {
    if (!Object.hasOwn(values, property)) continue;
    const choices = Array.isArray(values[property]) ? values[property] : [values[property]];
    const index = consumed.get(property) ?? 0;
    if (index < choices.length) { ordered.push([property, choices[index]]); consumed.set(property, index + 1); }
  }
  for (const [key, value] of entries) ordered.push(...(Array.isArray(value) ? value : [value]).slice(consumed.get(key) ?? 0).map(item => [key, item] as [string, unknown]));
  return ordered.filter(([key]) => /^--[\w-]+$|^[a-zA-Z-]+$/.test(key))
    .flatMap(([key, value]) => (Array.isArray(value) ? value : [value]).filter(item => typeof item === 'string' || (typeof item === 'number' && Number.isFinite(item))).map(item => sanitizeDesignCss(`${key}:${String(item)}`, 'declarationList'))).filter(Boolean).join(';');
}
/** Convert project rules to complete static CSS and validate each syntax-bearing field in its AST context.
 * A declaration-only sanitizer is insufficient: selector/state/at-rule strings can otherwise break out
 * of their intended rule and inject another rule before the editor's CSS loader sees them.
 */
export function stylesheetFromProject(value: unknown): string {
  if (typeof value === 'string') return sanitizeDesignCss(value);
  if (!Array.isArray(value)) return '';
  const record = (input: unknown): input is Record<string, unknown> => !!input && typeof input === 'object' && !Array.isArray(input);
  return value.map(rule => {
    if (!record(rule)) return '';
    const selectors = Array.isArray(rule.selectors) ? rule.selectors.map(selector => typeof selector === 'string' ? (selector.startsWith('#') || selector.startsWith('.') ? selector : `.${ident.encode(selector)}`) : record(selector) && typeof selector.name === 'string' ? `${selector.type === 2 ? '#' : selector.type === 3 ? '' : '.'}${ident.encode(selector.name)}` : '').filter(Boolean).join('') : typeof rule.selectors === 'string' ? rule.selectors : '';
    const state = typeof rule.state === 'string' && rule.state ? `:${rule.state}` : '';
    const declarations = record(rule.style) ? Object.fromEntries(Object.entries(rule.style).map(([key, item]) => [key, typeof item === 'string' && (rule.important === true || (Array.isArray(rule.important) && rule.important.includes(key))) && !item.endsWith('!important') ? `${item}!important` : item])) : {};
    const style = styleFromRecord(declarations, Array.isArray(rule.dcStyleOrder) ? rule.dcStyleOrder.filter((property): property is string => typeof property === 'string') : undefined);
    const selector = [selectors ? `${selectors}${state}` : '', typeof rule.selectorsAdd === 'string' ? rule.selectorsAdd : ''].filter(Boolean).join(',');
    try {
      if (selector) { const ast = parseCss(selector, { context: 'selectorList' }); if (ast.type !== 'SelectorList' || !safeCssTree(ast)) return ''; }
      if (state) {
        const ast = parseCss(state, { context: 'selector' });
        if (ast.type !== 'Selector' || ast.children.toArray().some(node => !['PseudoClassSelector', 'PseudoElementSelector'].includes(node.type)) || !safeCssTree(ast)) return '';
      }
      let css = selector ? `${selector}{${style}}` : '';
      if (rule.atRuleType !== undefined && rule.atRuleType !== '') {
        if (typeof rule.atRuleType !== 'string' || !['media', 'supports', 'container', 'layer', 'scope', 'font-face', 'starting-style'].includes(rule.atRuleType)) return '';
        if (rule.atRuleType === 'font-face') css = `@font-face{${style}}`;
        else {
          if (typeof rule.mediaText !== 'string') return '';
          if (rule.mediaText) { const ast = parseCss(rule.mediaText, { context: 'atrulePrelude', atrule: rule.atRuleType }); if (ast.type !== 'AtrulePrelude' || !safeCssTree(ast)) return ''; }
          css = `@${rule.atRuleType} ${rule.mediaText}{${css}}`;
        }
      }
      // The complete stylesheet passes the same declaration/resource checks as raw CSS.
      return sanitizeDesignCss(css);
    } catch (error) { if (error instanceof DesignCanvasError) throw error; return ''; }
  }).join('');
}
export function inlineDeclarations(input: string, removeProjectedHiddenOverride = false): Pick<DesignComponent, 'style' | 'dcStyleOrder'> {
  const result: Record<string, string | string[]> = Object.create(null) as Record<string, string | string[]>;
  const order: string[] = [];
  const ast = parseCss(sanitizeDesignCss(input, 'declarationList'), { context: 'declarationList', parseCustomProperty: true });
  if (removeProjectedHiddenOverride && ast.type === 'DeclarationList') {
    const final = ast.children.last;
    if (final?.type === 'Declaration' && final.property === 'display' && final.important && generate(final.value) === 'none') ast.children.pop();
  }
  walk(ast, node => {
    if (node.type !== 'Declaration') return;
    const value = `${generate(node.value)}${node.important ? '!important' : ''}`;
    const previous = result[node.property];
    order.push(node.property);
    result[node.property] = previous === undefined ? value : [...(Array.isArray(previous) ? previous : [previous]), value];
  });
  return order.length ? { style: result, dcStyleOrder: order } : {};
}
export function sanitizeAttributes(input: Record<string, unknown>, tag: string): Record<string, string> {
  const result: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [key, value] of Object.entries(input)) {
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') continue;
    if (key.startsWith('on') || /[\s<>="']/.test(key)) continue;
    const text = String(value);
    if (key === 'src' && tag === 'img' && isSafeResourceUrl(text)) result[key] = text;
    else if (key === 'href' && tag === 'a' && /^#[\w-]*$/.test(text)) result[key] = text;
    else if (attributes.has(key) || /^aria-[\w-]+$/.test(key) || /^data-dc-(?:id|locked|hidden|role)$/.test(key)) {
      // SVG paint resources are CSS values; they cannot introduce remote fetches.
      if (['fill', 'stroke', 'clip-path', 'mask'].includes(key)) {
        try { if (!safeCssTree(parseCss(text, { context: 'value' }))) continue; } catch (error) { if (error instanceof DesignCanvasError) throw error; continue; }
      }
      result[key] = text;
    }
  }
  return result;
}
export function sanitizeDesignHtml(input: string, elementType?: (tagName: string, namespaceURI: string) => string | undefined): SanitizedFragment {
  const document = parse(input, { sourceCodeLocationInfo: true });
  const html = document.childNodes.find(node => 'tagName' in node && node.tagName === 'html');
  const body = html && 'childNodes' in html ? html.childNodes.find(node => 'tagName' in node && node.tagName === 'body') : undefined;
  const projectionBody = body && 'attrs' in body && body.attrs.some(attr => attr.name === 'data-dc-artboard-id');
  const css: string[] = [];
  const convert = (node: DefaultTreeAdapterMap['node']): DesignComponent[] => {
    if (node.nodeName === '#text' && 'value' in node) {
      if (projectionBody && body && 'sourceCodeLocation' in body && body.sourceCodeLocation?.endTag && node.sourceCodeLocation && node.sourceCodeLocation.startOffset >= body.sourceCodeLocation.endTag.startOffset) return [];
      if (projectionBody && body && 'sourceCodeLocation' in body && body.sourceCodeLocation?.endTag && node.sourceCodeLocation && node.sourceCodeLocation.endOffset > body.sourceCodeLocation.endTag.startOffset && input.endsWith('</html>\n') && node.value.endsWith('\n')) return [{ type: 'textnode', content: node.value.slice(0, -1) }];
      return [{ type: 'textnode', content: node.value }];
    }
    if (!('tagName' in node)) return 'childNodes' in node ? node.childNodes.flatMap(convert) : [];
    if (node.tagName === 'style') {
      let text = node.childNodes.filter(child => child.nodeName === '#text').map(child => 'value' in child ? child.value : '').join('');
      if (projectionBody) text = text.replace(/^html,body\{margin:0;padding:0\}body\{width:[0-9.e+-]+px;height:[0-9.e+-]+px;overflow:hidden\}\n/, '').replace(/\[data-dc-hidden="true"\]\{display:none!important\}$/, '');
      css.push(sanitizeDesignCss(text));
      return [];
    }
    if (node.tagName === 'head') return node.childNodes.filter(child => 'tagName' in child && child.tagName === 'style').flatMap(convert);
    if (['html', 'head', 'body'].includes(node.tagName)) return node.childNodes.flatMap(convert);
    if (!isDesignTag(node.tagName)) return [];
    const type = elementType?.(node.tagName, node.namespaceURI);
    const raw = Object.fromEntries(node.attrs.map(attribute => [attribute.name, attribute.value]));
    return [{ ...(type ? { type } : {}), tagName: node.tagName, attributes: sanitizeAttributes(raw, node.tagName), ...(raw.style ? inlineDeclarations(raw.style, Boolean(projectionBody && raw['data-dc-hidden'] === 'true')) : {}), components: node.childNodes.flatMap(convert) }];
  };
  const components = convert(document);
  const rawBody = body && 'attrs' in body ? Object.fromEntries(body.attrs.map(attr => [attr.name, attr.value])) : {};
  const bodyAttributes = sanitizeAttributes(rawBody, 'body');
  const bodyStyle = rawBody.style ? inlineDeclarations(rawBody.style, Boolean(projectionBody && rawBody['data-dc-hidden'] === 'true')) : {};
  const wrapper = Object.keys(bodyAttributes).length || Object.keys(bodyStyle.style ?? {}).length ? { type: 'wrapper', attributes: bodyAttributes, ...bodyStyle, components } : undefined;
  return { components, css: css.filter(Boolean).join(''), ...(wrapper ? { wrapper } : {}) };
}
/** Serialize only static, recognized GrapesJS components; final HTML is parsed/sanitized again. */
export function componentHtml(value: JsonValue | DesignComponent, applyHiddenMetadata = false): string {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return '';
  const component = value as DesignComponent;
  if (component.type === 'textnode') return escapeHtml(component.content ?? '');
  const children = (component.components ?? []).map(child => componentHtml(child, applyHiddenMetadata)).join('');
  const tag = component.type === 'wrapper' ? 'body' : component.tagName ?? (component.type === 'image' ? 'img' : component.type === 'link' ? 'a' : 'div');
  if (tag !== 'body' && !isDesignTag(tag)) return '';
  const attrs = sanitizeAttributes(component.attributes ?? {}, tag);
  if (Array.isArray(component.classes)) attrs.class = component.classes.map(value => typeof value === 'string' ? value : value.name).join(' ');
  if (component.src && tag === 'img' && isSafeResourceUrl(component.src)) attrs.src = component.src;
  let style = styleFromRecord(component.style, component.dcStyleOrder);
  if (applyHiddenMetadata && attrs['data-dc-hidden'] === 'true') style = `${style}${style ? ';' : ''}display:none!important`;
  if (style) attrs.style = style;
  const attributesText = Object.entries(attrs).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, text]) => ` ${key}="${escapeHtml(text)}"`).join('');
  return `<${tag}${attributesText}>${voidTags.has(tag) ? '' : `${component.content ?? ''}${children}</${tag}>`}`;
}
