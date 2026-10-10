import { inheritedProperties, inheritanceProbeCss, inheritedSemanticValue } from '@designcanvas/core/design-content';

/** Resolve authored semantic inheritance in a scriptless, same-origin mirror.
 * The active editor DOM and canonical model are never mutated. */
export function boundaryInheritance(dom: Document, css: string, roots: Map<string, Element>) {
  const result: Record<string, Record<string, string>> = {};
  const inputs: Record<string, Record<string, string>> = {};
  const prefix = `--dc-probe-${crypto.randomUUID()}-`; const attribute = 'data-dc-inheritance-probe';
  const sourceElements = [dom.documentElement, ...Array.from(dom.documentElement.querySelectorAll('*'))];
  const tokens = new Map(sourceElements.map((element, index) => [element, `s${index}`]));
  const sources = new Map(sourceElements.map(element => [tokens.get(element)!, element]));
  const host = dom.defaultView!.frameElement?.ownerDocument ?? dom;
  const frame = host.createElement('iframe'); frame.setAttribute('sandbox', 'allow-same-origin'); frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = `position:fixed;left:-100000px;top:0;width:${dom.defaultView!.innerWidth}px;height:${dom.defaultView!.innerHeight}px;visibility:hidden;pointer-events:none;border:0`;
  host.body.appendChild(frame);
  try {
    const probe = frame.contentDocument!; const tree = probe.importNode(dom.documentElement, true);
    const mirrorElements = [tree, ...Array.from(tree.querySelectorAll('*'))];
    mirrorElements.forEach((element, index) => {
      const token = `s${index}`; element.setAttribute(attribute, token);
      if (!('style' in element)) return;
      const style = (element as HTMLElement).style;
      for (const property of inheritedProperties) {
        const value = style.getPropertyValue(property); if (!value) continue;
        const priority = style.getPropertyPriority(property);
        style.setProperty(prefix + property, value, priority);
        style.setProperty(prefix + 'owner-' + property, ['inherit', 'unset', 'revert', 'revert-layer'].includes(value.toLowerCase()) ? value : token, priority);
      }
    });
    tree.querySelectorAll('script,iframe,link,style').forEach(element => element.remove());
    // No resources are needed to resolve the inherited declaration cascade.
    tree.querySelectorAll('img,source,video,audio').forEach(element => { element.removeAttribute('src'); element.removeAttribute('srcset'); });
    probe.replaceChild(tree, probe.documentElement);
    const sheet = probe.createElement('style'); sheet.textContent = inheritanceProbeCss(css, prefix, attribute, selector => sourceElements.filter(element => { try { return element.matches(selector); } catch { return false; } }).map(element => tokens.get(element)!), (property, value) => dom.defaultView!.CSS.supports(property, value)); probe.head.appendChild(sheet);
    const rootFontSize = parseFloat(dom.defaultView!.getComputedStyle(dom.documentElement).fontSize);
    for (const [id, root] of roots) {
      const parent = root.parentElement ?? dom.documentElement;
      const computed = dom.defaultView!.getComputedStyle(parent); const typed = parent.computedStyleMap?.();
      const mirror = mirrorElements[sourceElements.indexOf(parent)]!; const authored = probe.defaultView!.getComputedStyle(mirror);
      const rootComputed = dom.defaultView!.getComputedStyle(root); const rootTyped = root.computedStyleMap?.();
      const rootAuthored = probe.defaultView!.getComputedStyle(mirrorElements[sourceElements.indexOf(root)]!);
      const properties = new Set([...inheritedProperties, ...Array.from(computed).filter(name => name.startsWith('--'))]);
      result[id] = {}; inputs[id] = {};
      for (const property of properties) {
        let value = typed?.get(property)?.toString() ?? computed.getPropertyValue(property);
        let semantic: string | undefined;
        if (property !== 'color' && !property.startsWith('--')) {
          const raw = authored.getPropertyValue(prefix + property).trim();
          const owner = sources.get(authored.getPropertyValue(prefix + 'owner-' + property).trim()) ?? parent;
          if (raw) semantic = inheritedSemanticValue(raw, parseFloat(dom.defaultView!.getComputedStyle(owner).fontSize), rootFontSize);
          value = semantic ?? value;
        }
        if (value) {
          inputs[id]![property] = value;
          const rootValue = rootTyped?.get(property)?.toString() ?? rootComputed.getPropertyValue(property);
          // A native declaration (e.g. h1 font size/weight) is not inheritance.
          // Preserve it on the copied boundary without mistaking authored root
          // rules for incoming parent inputs used by em/% conversions.
          const rootOwns = rootAuthored.getPropertyValue(prefix + 'owner-' + property).trim() === tokens.get(root);
          result[id]![property] = !semantic && !property.startsWith('--') && !rootOwns && rootValue ? rootValue : value;
        }
      }
    }
    return { defaults: result, inputs };
  } finally { frame.remove(); }
}
