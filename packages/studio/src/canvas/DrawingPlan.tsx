import type { DrawingRegion } from '@designcanvas/core';

export function remainingRegions(regions: DrawingRegion[] = [], painted: number) {
  let end = 0;
  return regions.map(region => {
    end += region.blocks;
    return { ...region, end };
  }).filter(region => region.end > painted);
}

export function DrawingPlan({ remaining }: { remaining: ReturnType<typeof remainingRegions> }) {
  if (!remaining.length) return null;
  return <svg className="drawing-plan" width="100%" height="100%" aria-hidden="true">
    {remaining.map(({ x, y, width, height, end }, i) => {
      const rect = { x, y, width, height, rx: Math.min(12, height / 5, width / 5) };
      return <rect key={end} className="drawing-region" data-active={i === 0} {...rect} />;
    })}
  </svg>;
}
