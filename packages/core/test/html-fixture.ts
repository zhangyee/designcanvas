import { parse } from 'parse5';
import type { DefaultTreeAdapterMap } from 'parse5';

export function elements(html: string): DefaultTreeAdapterMap['element'][] {
  const result: DefaultTreeAdapterMap['element'][] = [];
  const visit = (node: DefaultTreeAdapterMap['node']) => {
    if ('tagName' in node) result.push(node);
    if ('childNodes' in node) node.childNodes.forEach(visit);
  };
  visit(parse(html)); return result;
}
