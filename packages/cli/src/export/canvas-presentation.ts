import { DesignCanvasError, type CanvasSection, type TaskReadView } from '@designcanvas/core';
import { orcaJson, selectLocalWorktree } from '../hosts/orca.js';

export interface CanvasPresentation { theme: 'dark' | 'light' | 'warm'; zoom: number }
export interface CaptionRectangle { x: number; y: number; width: number; height: number }
interface CaptionSlot { kind: 'section' | 'board'; text: string; subtitle?: string; x: number; y: number; width: number; height: number; worldX: number; worldY: number; artboardId?: string }
export interface CaptionAtlas { width: number; height: number; captureScale: 1 | 2; html: string; slots: CaptionSlot[]; presentation: CanvasPresentation; background: string }
export interface CaptionRegion { source: CaptionRectangle; rectangle: CaptionRectangle; artboardId?: string }
const themes = {
  dark: { background: '#171717', title: 'rgba(255,255,255,.9)', subtitle: 'rgba(255,255,255,.6)', label: 'rgba(255,255,255,.7)' },
  light: { background: '#ededeb', title: 'rgba(40,30,20,.85)', subtitle: 'rgba(60,50,40,.6)', label: 'rgba(60,50,40,.7)' },
  warm: { background: '#f0eee9', title: 'rgba(40,30,20,.85)', subtitle: 'rgba(60,50,40,.6)', label: 'rgba(60,50,40,.7)' },
};
const escape = (text: string) => text.replace(/[&<>"']/g, value => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[value]!);
/** One bounded, passive document. All positions here are screen CSS pixels. */
export function createCaptionAtlas(sections: CanvasSection[], manifest: TaskReadView, ids: string[], presentation: CanvasPresentation): CaptionAtlas {
  const colors = themes[presentation.theme], zoom = presentation.zoom;
  const slots: CaptionSlot[] = [];
  const selected = sections.filter(section => section.boards.some(board => ids.includes(board.id)));
  if (selected.length > 30 || ids.length > 30) throw new DesignCanvasError('INVALID_INPUT', 'Too many canvas captions');
  for (const section of selected) {
    slots.push({ kind: 'section', text: section.title, subtitle: section.subtitle, x: 0, y: slots.length * 64, width: 600, height: 60, worldX: section.x, worldY: section.y });
    for (const board of section.boards.filter(board => ids.includes(board.id))) {
      const name = manifest.variants.flatMap(variant => variant.artboards).find(reference => reference.id === board.id)!.name;
      // A fixed maximum slot keeps the atlas bounded even for enormous boards.
      // Visible labels use the board's screen width, with a generous 4096px cap.
      slots.push({ kind: 'board', text: name, x: 0, y: slots.length * 64, width: Math.min(4096, board.width * zoom), height: 24, worldX: board.x, worldY: board.y - 28 / zoom, artboardId: board.id });
    }
  }
  const width = Math.max(1, Math.ceil(Math.max(...slots.map(slot => slot.width))));
  const panelHeight = Math.max(1, slots.length * 64), height = panelHeight * 2;
  // Both panels share one capture. The largest atlas uses 1x to stay within
  // the existing screenshot budget; artboard capture scale is unaffected.
  const captureScale = width * height * 4 <= 64_000_000 ? 2 : 1;
  const panel = (mask: boolean) => slots.map((slot, index) => `<section${mask ? '' : ` data-caption="${index}"`} style="left:${slot.x}px;top:${slot.y}px;max-width:${slot.width}px;height:${slot.height}px"><div class="measure">${slot.kind === 'section' ? `<div class="title">${escape(slot.text)}</div><div class="subtitle">${escape(slot.subtitle!)}</div>` : `<div class="label">${escape(slot.text)}</div>`}</div></section>`).join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>*{box-sizing:border-box}html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden;background:${colors.background};font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif}.mask{position:absolute;left:0;top:${panelHeight}px;width:${width}px;height:${panelHeight}px;background:#000}.mask section{filter:brightness(0) invert(1)}section{position:absolute;white-space:nowrap;overflow:hidden}.measure{display:inline-block;max-width:100%;vertical-align:top}.title{font-size:28px;font-weight:600;letter-spacing:-.4px;line-height:34px;margin-bottom:6px;color:${colors.title}}.subtitle{font-size:16px;line-height:19px;color:${colors.subtitle}}.title,.subtitle,.label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.label{font-size:15px;font-weight:500;line-height:24px;color:${colors.label}}</style></head><body>${panel(false)}<div class="mask">${panel(true)}</div></body></html>`;
  return { width, height, captureScale, html, slots, presentation: { ...presentation }, background: colors.background };
}
/** The only browser expression used for captions: no user text or executable DOM. */
export const captionMetricsExpression = `JSON.stringify(Array.from(document.querySelectorAll('section[data-caption]')).slice(0,61).map(element => { const rect = element.getBoundingClientRect(); return { index: Number(element.getAttribute('data-caption')), x: rect.x, y: rect.y, width: rect.width, height: rect.height }; }))`;
export function captionRegions(atlas: CaptionAtlas, value: unknown): CaptionRegion[] {
  const invalid = () => new DesignCanvasError('INVALID_CAPTION_METRICS', 'Canvas caption dimensions could not be verified');
  if (!Array.isArray(value) || value.length !== atlas.slots.length) throw invalid();
  return value.map((raw: unknown, index) => {
    const slot = atlas.slots[index]!;
    if (!raw || typeof raw !== 'object') throw invalid();
    const rect = raw as CaptionRectangle & { index: number };
    if (rect.index !== index || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.x !== slot.x || rect.y !== slot.y || rect.width <= 0 || rect.width > slot.width + .02 || rect.height !== slot.height || rect.x + rect.width > atlas.width || rect.y + rect.height > atlas.height) throw invalid();
    const source = { x: rect.x, y: rect.y, width: Math.min(slot.width, rect.width), height: slot.height };
    return { source, rectangle: { x: slot.worldX, y: slot.worldY, width: source.width / atlas.presentation.zoom, height: source.height / atlas.presentation.zoom }, ...(slot.artboardId ? { artboardId: slot.artboardId } : {}) };
  });
}
export async function readCaptionRegions(atlas: CaptionAtlas, input: { pageId: string; pageUrl: string; worktree: string }): Promise<CaptionRegion[]> {
  const selector = await selectLocalWorktree(input.worktree);
  // The exact expected URL is checked by Orca immediately before this fixed read.
  // Its result and URL are deliberately never included in diagnostics.
  const response = await orcaJson<{ result?: unknown }>('eval', ['--page', input.pageId, '--worktree', selector, '--expect-url', input.pageUrl, '--expression', captionMetricsExpression], { maximumBytes: 32 * 1024 });
  let value = response?.result;
  if (typeof value === 'string') { try { value = JSON.parse(value); } catch { value = undefined; } }
  return captionRegions(atlas, value);
}
export function presentationBounds(boards: CaptionRectangle[], regions: CaptionRegion[], zoom: number): CaptionRectangle[] {
  const scene = [...boards, ...regions.map(region => region.rectangle)];
  const padding = 32 / zoom;
  const x = Math.min(...scene.map(rect => rect.x)), y = Math.min(...scene.map(rect => rect.y));
  const right = Math.max(...scene.map(rect => rect.x + rect.width)), bottom = Math.max(...scene.map(rect => rect.y + rect.height));
  return [...scene, { x: x - padding, y: y - padding, width: right - x + 2 * padding, height: bottom - y + 2 * padding }];
}
