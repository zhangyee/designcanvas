import type { Editor, StyleProps } from 'grapesjs';
import { markCssDeclarationBlocks, type CssDeclaration } from '@designcanvas/core/design-content';

export function createStylesheetParser(editor: Editor, ownerDocument: Document) {
  const probe = ownerDocument.createElement('div').style;
  const prefix = `--dc-css-block-${crypto.randomUUID()}-`;

  function parseDeclaration({ property, value, important }: CssDeclaration) {
    probe.cssText = `${property}:${value}${important ? '!important' : ''}`;
  }

  return (css: string) => {
    if (!css.includes('(')) return editor.Parser.parseCss(css);
    const marked = markCssDeclarationBlocks(css, prefix, declarations => declarations.some(declaration => {
      if (declaration.property.startsWith('--') || !declaration.value.includes('(')) return false;
      parseDeclaration(declaration);
      // Pending substitution leaves the shorthand's computed longhand values unavailable to the CSSOM parser.
      return Array.from(probe).some(property => probe.getPropertyValue(property) === '');
    }));
    const rules = editor.Parser.parseCss(marked.css);
    if (marked.blocks.size === 0) return rules;

    function restore(style: StyleProps): StyleProps {
      const entries = Object.entries(style);
      const marker = entries.find(([key]) => marked.blocks.has(key))?.[0];
      const declarations = marker === undefined ? undefined : marked.blocks.get(marker);
      const restored = new Map<string, StyleProps[string]>();
      if (declarations) {
        const priority = new Set<string>();
        for (const declaration of declarations) {
          const { property, value, important } = declaration;
          if (!important && priority.has(property)) continue;
          parseDeclaration(declaration);
          if (probe.length === 0) continue;
          if (important) priority.add(property);
          restored.delete(property);
          restored.set(property, `${value}${important ? ' !important' : ''}`);
        }
      }
      for (const [key, value] of entries) {
        if (value && typeof value === 'object' && !Array.isArray(value)) restored.set(key, restore(value as StyleProps));
        else if (!declarations) restored.set(key, value);
      }
      return Object.fromEntries(restored);
    }

    for (const rule of rules) if (rule.style) rule.style = restore(rule.style);
    return rules;
  };
}
