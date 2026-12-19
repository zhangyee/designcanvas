import { DesignCanvasError } from '@designcanvas/core';
import { captionRegions, readCaptionRegions, type CaptionAtlas, type CaptionRegion } from './canvas-presentation.js';
import { captureArtboard, closeExportTab, createExportTab } from './orca-capture.js';
import type { createExportStaging } from './staging-area.js';
import { openWebKitCapture } from './webkit-capture.js';

interface CaptureInput {
  pageUrl: string;
  width: number;
  height: number;
  scale: 1 | 2 | 3 | 0.5 | 0.25;
}
interface ExportCapture {
  capture(input: CaptureInput): Promise<Buffer>;
  captureCaptions(input: CaptureInput, atlas: CaptionAtlas): Promise<{ png: Buffer; regions: CaptionRegion[] }>;
  close(): Promise<void>;
}

export async function openExportCapture(projectRoot: string, area: Awaited<ReturnType<typeof createExportStaging>>): Promise<ExportCapture> {
  const backend = process.env.DESIGNCANVAS_EXPORT_BACKEND ?? 'webkit';
  if (backend === 'webkit') {
    const renderer = await openWebKitCapture();
    return {
      capture: async input => (await renderer.capture(input)).png,
      async captureCaptions(input, atlas) {
        const { png, metrics } = await renderer.capture({ ...input, captions: true });
        return { png, regions: captionRegions(atlas, metrics) };
      },
      close: renderer.close,
    };
  }
  if (backend !== 'orca') throw new DesignCanvasError('INVALID_INPUT', 'DESIGNCANVAS_EXPORT_BACKEND accepts webkit or orca');
  const pageId = await createExportTab(projectRoot);
  const record = async (url: string) => area.recordPage({ id: pageId, worktree: projectRoot, url });
  try { await record('about:blank'); }
  catch (error) {
    await closeExportTab(pageId, projectRoot).catch(() => {});
    throw error;
  }
  const capture = (input: CaptureInput) => captureArtboard({ ...input, pageId, worktree: projectRoot, beforeNavigate: record });
  return {
    capture,
    async captureCaptions(input, atlas) {
      const png = await capture(input);
      const regions = await readCaptionRegions(atlas, { pageId, worktree: projectRoot, pageUrl: input.pageUrl });
      return { png, regions };
    },
    close: () => closeExportTab(pageId, projectRoot),
  };
}
