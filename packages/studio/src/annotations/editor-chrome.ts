// DOM identity, not CSS classes: a design is allowed to use the same class names as tools.
const roots = new WeakMap<Document, Set<Element>>();
export function registerEditorChrome(document: Document, elements: Element[]): () => void {
  const current = roots.get(document) ?? new Set<Element>(); roots.set(document, current);
  elements.forEach(element => current.add(element));
  return () => elements.forEach(element => current.delete(element));
}
export function isEditorChrome(element: Element | null): boolean {
  if (!element) return false;
  return [...(roots.get(element.ownerDocument) ?? [])].some(root => root.contains(element));
}
export function editorChromeElements(document: Document): Element[] {
  return [...(roots.get(document) ?? [])].flatMap(root => [root, ...root.querySelectorAll('*')]);
}
