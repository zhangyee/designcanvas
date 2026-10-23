import { viewAction, test, expect, core } from './fixture.js';
import type { AnnotationSurface } from '../src/annotations/surface.js';
import type { Page } from '@playwright/test';

async function installShim(page: Page) {
  await page.addInitScript(() => {
    const host = window as unknown as { designCanvasAnnotations: unknown; annotationSurface?: unknown };
    host.designCanvasAnnotations = { registerSurface(surface: unknown) { host.annotationSurface = surface; return () => { delete host.annotationSurface; }; } };
  });
}

test('annotations reject an old visible projection while its replacement is loading', async ({ page, design }) => {
  await installShim(page);
  const manifest = await core.readTask(design.project, design.taskId); const ref = manifest.variants[0]!.artboards[1]!;
  const artboard = core.ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await core.getObject(core.openTask(design.project, design.taskId), ref.object)).toString()));
  artboard.projectData.dcCanvas = { x: 180, y: 100 };
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard }, { type: 'artboard.replace', artboard: { ...design.artboard, width: 120 } }] });
  await design.open();
  const frame = page.locator('iframe[title="Preview: Second"]');
  await expect(frame.contentFrame().locator('body')).toHaveAttribute('data-dc-task-revision', '2');
  let release = () => {}; let requested = () => {};
  const requestedPromise = new Promise<void>(resolve => { requested = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/artboards/${ref.id}/projection?revision=3`, async route => { requested(); await gate; await route.continue(); });
  try {
    const updated = { ...structuredClone(artboard), width: 400, height: 300, name: 'Updated second' };
    (updated.projectData.pages as { component: { components: { components: { content: string }[] }[] } }[])[0]!.component.components[0]!.components[0]!.content = 'Changed label';
    await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 2, operations: [{ type: 'artboard.replace', artboard: updated }] });
    await requestedPromise;
    await page.getByRole('button', { name: 'Save status details', exact: true }).click(); await expect(page.locator('.studio-status')).toContainText('revision 3');
    const delayed = page.locator('iframe[title="Preview: Updated second"]');
    await expect(delayed.contentFrame().locator('body')).toHaveAttribute('data-dc-task-revision', '2');
    await expect(delayed.contentFrame().getByText('Layer 1', { exact: true })).toBeVisible();
    const bounds = (await delayed.boundingBox())!;
    const result = await page.evaluate(({ bounds, id }) => {
      const surface = (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface;
      return { point: surface.resolvePoint(bounds.x + 90, bounds.y + 20), region: surface.resolveRegion({ x: bounds.x + 80, y: bounds.y + 10, width: 20, height: 20 }), artboard: surface.resolveArtboard(id) };
    }, { bounds, id: ref.id });
    expect(result).toEqual({ point: undefined, region: undefined, artboard: undefined });
    release();
    await expect(delayed.contentFrame().locator('body')).toHaveAttribute('data-dc-task-revision', '3');
    await expect(delayed.contentFrame().getByText('Changed label', { exact: true })).toBeVisible();
    const fresh = await page.evaluate(id => (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface.resolveArtboard(id), ref.id);
    expect(fresh?.metadata).toMatchObject({ revision: 3, label: 'Updated second', artboard: ref.id });
  } finally { release(); }
});

test('annotations ignore dock-hidden regions and clip partially visible regions to the canvas viewport', async ({ page, design }) => {
  await installShim(page); await design.open();
  const canvas = page.locator('.canvas-viewport');
  await canvas.dispatchEvent('wheel', { deltaX: -900, deltaY: 0 });
  await expect.poll(async () => (await page.locator('.gjs-frame').boundingBox())!.x).toBeGreaterThan(900);
  const bounds = (await page.locator('.gjs-frame').boundingBox())!; const viewport = (await canvas.boundingBox())!;
  const result = await page.evaluate(({ bounds, viewport }) => {
    const surface = (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface;
    return {
      hiddenPoint: surface.resolvePoint(viewport.x + viewport.width + 30, bounds.y + 120),
      hiddenRegion: surface.resolveRegion({ x: viewport.x + viewport.width + 20, y: bounds.y + 110, width: 20, height: 20 }),
      partial: surface.resolveRegion({ x: viewport.x + viewport.width - 40, y: bounds.y + 120, width: 60, height: 20 }),
    };
  }, { bounds, viewport });
  expect(result.hiddenPoint).toBeUndefined(); expect(result.hiddenRegion).toBeUndefined();
  expect(result.partial?.metadata.artboard).toBe(design.artboard.id);
  // Chromium rounds hits at the dock's right clipping edge; ownership keeps
  // the existing quarter-pixel proof guard inside that native boundary.
  expect(result.partial?.region).toEqual({ x: viewport.x + viewport.width - 40 - bounds.x, y: 120, width: 38.75, height: 20 });
});

test('annotations resolve only the top visible artboard in an overlap', async ({ page, design }) => {
  await installShim(page);
  const manifest = await core.readTask(design.project, design.taskId); const ref = manifest.variants[0]!.artboards[1]!;
  const artboard = core.ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await core.getObject(core.openTask(design.project, design.taskId), ref.object)).toString()));
  artboard.projectData.dcCanvas = { x: 0, y: 0 };
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard }] });
  await design.open(); await page.getByRole('button', { name: /^Second #/ }).click();
  const bounds = (await page.locator('.gjs-frame').boundingBox())!;
  const result = await page.evaluate(bounds => {
    const surface = (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface;
    return { point: surface.resolvePoint(bounds.x + 120, bounds.y + 120), region: surface.resolveRegion({ x: bounds.x + 110, y: bounds.y + 110, width: 20, height: 20 }) };
  }, bounds);
  expect(result.point?.metadata.artboard).toBe(artboard.id);
  expect(result.region?.metadata.artboard).toBe(artboard.id);
  expect(result.region?.region).toEqual({ x: 110, y: 110, width: 20, height: 20 });
});

for (const zoomed of [false, true]) for (const coverage of ['full', 'partial'] as const) {
  test(`annotations exclude ${coverage} tool coverage from passive design pixels (zoomed: ${zoomed})`, async ({ page, design }) => {
    await installShim(page);
    const manifest = await core.readTask(design.project, design.taskId); const ref = manifest.variants[0]!.artboards[1]!;
    const artboard = core.ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await core.getObject(core.openTask(design.project, design.taskId), ref.object)).toString()));
    artboard.projectData.dcCanvas = { x: 180, y: 100 };
    await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard }, { type: 'artboard.replace', artboard: { ...design.artboard, width: 120 } }] });
    await design.open();
    const frame = page.locator('iframe[title="Preview: Second"]');
    await expect(frame.contentFrame().locator('body')).toHaveAttribute('data-dc-task-revision', '2');
    if (zoomed) await (await viewAction(page, 'Zoom out')).click();
    // Artboard actions use outside-card chrome; activation uses the passive host.
    // Preserve native ownership checks with a real tool-sized obstruction in its old home.
    await frame.evaluate(element => { const tool = document.createElement('button'); tool.textContent = 'Synthetic tool'; tool.setAttribute('aria-label', 'Synthetic tool'); tool.style.cssText = 'position:absolute;left:4px;top:4px;width:90px;height:28px;margin:0;padding:0;z-index:2'; element.parentElement!.append(tool); });
    const button = page.getByRole('button', { name: 'Synthetic tool', exact: true });
    const bounds = (await button.boundingBox())!;
    // Independently read the button's logical layout boundary; no resolver helper builds expectations.
    const right = await button.evaluate(element => (element as HTMLElement).offsetLeft + parseFloat(getComputedStyle(element).width));
    const result = await page.evaluate(({ bounds, coverage }) => {
      const surface = (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface;
      const x = coverage === 'full' ? bounds.x + 10 : bounds.x + bounds.width - 10;
      const y = bounds.y + bounds.height / 2 - 4;
      return {
        region: surface.resolveRegion({ x, y, width: coverage === 'full' ? 10 : 30, height: 8 }),
        coveredPoint: surface.resolvePoint(bounds.x + 15, bounds.y + bounds.height / 2),
        exposed: surface.resolveRegion({ x: bounds.x + bounds.width + 5, y, width: 10, height: 8 }),
      };
    }, { bounds, coverage });
    if (coverage === 'full') expect(result.region).toBeUndefined();
    else {
      expect(result.region?.metadata.artboard).toBe(artboard.id);
      // The native ownership transition needs one 0.25px guard after its last
      // rejected precision cell; it must not move the exposed request edge.
      const precision = zoomed ? 0.3 : 0.25;
      expect(result.region!.region!.x).toBeGreaterThanOrEqual(right - 0.01);
      expect(result.region!.region!.x).toBeLessThanOrEqual(right + precision * 2 + 0.01);
      expect(result.region!.region!.x + result.region!.region!.width).toBeCloseTo(right + (zoomed ? 24 : 20), 1);
      expect(result.region?.region?.height).toBeCloseTo(zoomed ? 9.6 : 8, 1);
    }
    expect(result.coveredPoint).toBeUndefined();
    expect(result.exposed?.metadata.artboard).toBe(artboard.id);
  });
}

test('annotations exclude the active editor resize handle from design pixels', async ({ page, design }) => {
  await installShim(page); await design.open();
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  const handle = page.frameLocator('.gjs-frame').locator('.moveable-control[data-direction="se"]');
  await expect(handle).toBeVisible();
  const bounds = (await handle.boundingBox())!;
  const result = await page.evaluate(bounds => {
    const surface = (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface;
    const x = bounds.x + bounds.width / 2; const y = bounds.y + bounds.height / 2;
    return { point: surface.resolvePoint(x, y), region: surface.resolveRegion({ x: x - 1, y: y - 1, width: 2, height: 2 }) };
  }, bounds);
  expect(result).toEqual({ point: undefined, region: undefined });
});

for (const [size, mask] of [[14, false], [100, false], [14, 'element'], [14, 'body'], [14, 'html']] as const) test(`annotations join ownership across a real ${size}px Moveable bbox boundary${mask ? ` beneath overlapping ${mask} design` : ''}`, async ({ page, design }) => {
  await installShim(page); await design.open();
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  const handle = page.frameLocator('.gjs-frame').locator('.moveable-control[data-direction="se"]');
  await expect(handle).toBeVisible();
  await handle.evaluate((element, size) => Object.assign((element as HTMLElement).style, { width: `${size}px`, height: `${size}px`, left: '180px', top: '120px', margin: '0', border: '0', transform: 'none', borderRadius: '50%' }), size);
  if (mask) await handle.evaluate((element, mask) => {
    const bounds = element.getBoundingClientRect(); const doc = element.ownerDocument;
    const css = `position:fixed;left:${bounds.x + 0.5}px;top:${bounds.y - 2}px;width:20px;height:20px;background:white;z-index:2147483647`;
    if (mask === 'element') { const cover = doc.createElement('div'); cover.style.cssText = css; doc.body.append(cover); }
    else { const style = doc.createElement('style'); style.textContent = `${mask}::after{content:"";${css}}`; doc.head.append(style); }
  }, mask);
  const bounds = (await handle.boundingBox())!;
  const result = await page.evaluate(({ bounds, size }) => {
    const surface = (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface;
    const frame = document.querySelector<HTMLIFrameElement>('.gjs-frame')!; const box = frame.getBoundingClientRect();
    const inner = frame.contentDocument!; const root = inner.querySelector('.moveable-control-box')!;
    const scale = box.width / 800;
    const requested = { x: bounds.x - 2, y: bounds.y + (size === 14 ? 6 : 0), width: 4, height: 2 };
    const owned = (x: number, y: number) => document.elementFromPoint(x, y) === frame && !root.contains(inner.elementFromPoint((x - box.x) / scale, (y - box.y) / scale));
    let queries = 0;
    const restore = [document, ...Array.from(document.querySelectorAll('iframe')).flatMap(item => item.contentDocument ? [item.contentDocument] : [])].map(doc => {
      const original = doc.elementFromPoint; const originalAll = doc.elementsFromPoint;
      doc.elementFromPoint = function (x, y) { queries++; return original.call(this, x, y); };
      doc.elementsFromPoint = function (x, y) { queries++; return originalAll.call(this, x, y); };
      return () => { doc.elementFromPoint = original; doc.elementsFromPoint = originalAll; };
    });
    const started = performance.now();
    let hit: ReturnType<AnnotationSurface['resolveRegion']>;
    try { hit = surface.resolveRegion(requested); }
    finally { restore.forEach(fn => fn()); }
    const elapsedMs = performance.now() - started;
    let invalid: { x: number; y: number } | undefined;
    if (hit?.region) {
      const rect = { x: box.x + hit.region.x * scale, y: box.y + hit.region.y * scale, width: hit.region.width * scale, height: hit.region.height * scale };
      const nx = Math.ceil(rect.width / 0.05); const ny = Math.ceil(rect.height / 0.05);
      for (let row = 0; row <= ny && !invalid; row++) for (let col = 0; col <= nx; col++) {
        const x = rect.x + rect.width * col / nx; const y = rect.y + rect.height * row / ny;
        if (!owned(x, y)) { invalid = { x, y }; break; }
      }
    }
    const stack = inner.elementsFromPoint((bounds.x + 1 - box.x) / scale, (bounds.y + 6 - box.y) / scale).map(element => ({ tag: element.tagName, chrome: root.contains(element) }));
    return { hit, invalid, queries, elapsedMs, stack };
  }, { bounds, size });
  await test.info().attach('moveable-ownership-proof', { body: JSON.stringify(result), contentType: 'application/json' });
  expect(result.hit?.metadata.artboard).toBe(design.artboard.id);
  if (mask === 'body' || mask === 'html') {
    expect(result.stack[0]).toEqual({ tag: mask.toUpperCase(), chrome: false });
    expect(result.stack.some(item => item.chrome)).toBe(true);
  }
  expect(result.invalid).toBeUndefined();
  expect(result.queries).toBeLessThanOrEqual(32000);
  if (size === 100) expect(result.hit!.region!.width * result.hit!.region!.height).toBeGreaterThanOrEqual(5.25);
});

test('annotations prove growing safe requests around a fully masked real Moveable locally', async ({ page, design }) => {
  await installShim(page); await design.open();
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  const handle = page.frameLocator('.gjs-frame').locator('.moveable-control[data-direction="se"]');
  await expect(handle).toBeVisible();
  await handle.evaluate(element => {
    Object.assign((element as HTMLElement).style, { width: '14px', height: '14px', left: '380px', top: '220px', margin: '0', border: '0', transform: 'none', borderRadius: '50%' });
    const bounds = element.getBoundingClientRect(); const cover = element.ownerDocument.createElement('div');
    cover.style.cssText = `position:fixed;left:${bounds.x - 1}px;top:${bounds.y - 1}px;width:17px;height:17px;background:white;z-index:2147483647`;
    element.ownerDocument.body.append(cover);
  });
  const bounds = (await handle.boundingBox())!;
  const results = await page.evaluate(bounds => {
    const surface = (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface;
    const frame = document.querySelector<HTMLIFrameElement>('.gjs-frame')!; const box = frame.getBoundingClientRect();
    const inner = frame.contentDocument!; const root = inner.querySelector('.moveable-control-box')!;
    return [20, 30, 200].map(size => {
      const requested = { x: bounds.x + 7 - size / 2, y: bounds.y + 7 - size / 2, width: size, height: size };
      // Check every 0.125px sample independently before measuring the resolver.
      let invalid: { x: number; y: number } | undefined;
      for (let y = requested.y; y <= requested.y + size && !invalid; y += 0.125) for (let x = requested.x; x <= requested.x + size; x += 0.125) {
        const top = inner.elementFromPoint(x - box.x, y - box.y);
        if (document.elementFromPoint(x, y) !== frame || !top || root.contains(top)) { invalid = { x, y }; break; }
      }
      let queries = 0;
      const restore = [document, ...Array.from(document.querySelectorAll('iframe')).flatMap(item => item.contentDocument ? [item.contentDocument] : [])].map(doc => {
        const original = doc.elementFromPoint; const originalAll = doc.elementsFromPoint;
        doc.elementFromPoint = function (x, y) { queries++; return original.call(this, x, y); };
        doc.elementsFromPoint = function (x, y) { queries++; return originalAll.call(this, x, y); };
        return () => { doc.elementFromPoint = original; doc.elementsFromPoint = originalAll; };
      });
      let hit: ReturnType<AnnotationSurface['resolveRegion']>; const started = performance.now();
      try { hit = surface.resolveRegion(requested); } finally { restore.forEach(fn => fn()); }
      return { size, invalid, hit, queries, elapsedMs: performance.now() - started, expected: { ...requested, x: requested.x - box.x, y: requested.y - box.y } };
    });
  }, bounds);
  await test.info().attach('moveable-local-mask-proof', { body: JSON.stringify(results), contentType: 'application/json' });
  for (const result of results) {
    expect(result.invalid).toBeUndefined();
    expect(result.hit?.metadata.artboard).toBe(design.artboard.id);
    expect(result.hit?.region).toEqual(result.expected);
    expect(result.queries).toBeLessThanOrEqual(32000);
  }
  expect(results[2]!.queries).toBeLessThanOrEqual(results[0]!.queries * 2 + 256);
});

for (const mode of ['normal', 'zoom', 'transformed'] as const) for (const size of [2, 3, 14]) {
  test(`annotations return only owned pixels at a ${size}px circular handle corner (${mode})`, async ({ page, design }) => {
    await installShim(page); await design.open();
    await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
    if (mode === 'zoom') await (await viewAction(page, 'Zoom out')).click();
    const handle = page.frameLocator('.gjs-frame').locator('.moveable-control[data-direction="se"]');
    await expect(handle).toBeVisible();
    if (mode === 'transformed') await handle.evaluate(element => Object.assign((element as HTMLElement).style, { left: '180px', top: '120px', transform: 'rotate(30deg) scale(1.2, 0.8)' }));
    const bounds = (await handle.boundingBox())!;
    const result = await page.evaluate(({ bounds, size }) => {
      const surface = (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface;
      const frame = document.querySelector<HTMLIFrameElement>('.gjs-frame')!; const box = frame.getBoundingClientRect();
      const inner = frame.contentDocument!; const root = inner.querySelector('.moveable-control-box')!;
      const scale = box.width / 800;
      const requested = { x: bounds.x, y: bounds.y, width: size * scale, height: size * scale };
      const owned = (x: number, y: number) => document.elementFromPoint(x, y) === frame && !root.contains(inner.elementFromPoint((x - box.x) / scale, (y - box.y) / scale));
      // The corner has a real visible design patch, so a conservative resolver must not lose it.
      const cornerVisible = owned(requested.x + 0.125, requested.y + 0.125);
      const hit = surface.resolveRegion(requested); const repeated = surface.resolveRegion(requested);
      let invalid: { x: number; y: number } | undefined;
      if (hit?.region) {
        const rect = { x: box.x + hit.region.x * scale, y: box.y + hit.region.y * scale, width: hit.region.width * scale, height: hit.region.height * scale };
        // Independent, denser-than-contract probe of the entire returned rectangle, including edges.
        const nx = Math.ceil(rect.width / 0.1); const ny = Math.ceil(rect.height / 0.1);
        for (let iy = 0; iy <= ny && !invalid; iy++) for (let ix = 0; ix <= nx; ix++) {
          const x = rect.x + rect.width * ix / nx; const y = rect.y + rect.height * iy / ny;
          if (!owned(x, y)) { invalid = { x, y }; break; }
        }
      }
      return { cornerVisible, hit, repeated, invalid };
    }, { bounds, size });
    expect(result.cornerVisible).toBe(true);
    expect(result.hit?.metadata.artboard).toBe(design.artboard.id);
    expect(result.hit?.region?.width).toBeGreaterThan(0);
    expect(result.hit?.region?.height).toBeGreaterThan(0);
    expect(result.invalid).toBeUndefined();
    expect(result.repeated).toEqual(result.hit);
  });
}

test('annotations bound real hit-test work and fail closed when a chrome region exceeds the budget', async ({ page, design }) => {
  await installShim(page); await design.open();
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  const handle = page.frameLocator('.gjs-frame').locator('.moveable-control[data-direction="se"]');
  await expect(handle).toBeVisible();
  // A large real circular tool stresses fine ownership work; no mocked rectangles or hit results.
  await handle.evaluate(element => Object.assign((element as HTMLElement).style, { width: '280px', height: '280px', left: '200px', top: '200px', transform: 'none' }));
  const bounds = (await handle.boundingBox())!;
  const result = await page.evaluate(bounds => {
    const surface = (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface;
    const documents = [document, ...Array.from(document.querySelectorAll('iframe')).flatMap(frame => frame.contentDocument ? [frame.contentDocument] : [])];
    let queries = 0; const restore = documents.map(doc => {
      const original = doc.elementFromPoint; const originalAll = doc.elementsFromPoint;
      doc.elementFromPoint = function (x, y) { queries++; return original.call(this, x, y); };
      doc.elementsFromPoint = function (x, y) { queries++; return originalAll.call(this, x, y); };
      return () => { doc.elementFromPoint = original; doc.elementsFromPoint = originalAll; };
    });
    const started = performance.now();
    try { return { hit: surface.resolveRegion(bounds), queries, elapsedMs: performance.now() - started }; }
    finally { restore.forEach(fn => fn()); }
  }, bounds);
  await test.info().attach('large-ownership-budget', { body: JSON.stringify(result), contentType: 'application/json' });
  expect(result.hit).toBeUndefined();
  expect(result.queries).toBeLessThanOrEqual(32000);
});

test('annotations do not rasterize an entire artboard to avoid its small tool controls', async ({ page, design }) => {
  await installShim(page); await design.open();
  await page.getByRole('button', { name: 'Layer 1', exact: true }).click();
  await expect(page.frameLocator('.gjs-frame').locator('.moveable-control[data-direction="se"]')).toBeVisible();
  const result = await page.evaluate(() => {
    const surface = (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface;
    const frame = document.querySelector<HTMLIFrameElement>('.gjs-frame')!;
    const documents = [document, ...Array.from(document.querySelectorAll('iframe')).flatMap(item => item.contentDocument ? [item.contentDocument] : [])];
    let queries = 0; const counts = documents.map(() => 0); const started = performance.now(); const restore = documents.map((doc, index) => {
      const original = doc.elementFromPoint; const originalAll = doc.elementsFromPoint;
      doc.elementFromPoint = function (x, y) { queries++; counts[index]!++; return original.call(this, x, y); };
      doc.elementsFromPoint = function (x, y) { queries++; counts[index]!++; return originalAll.call(this, x, y); };
      return () => { doc.elementFromPoint = original; doc.elementsFromPoint = originalAll; };
    });
    try { return { hit: surface.resolveRegion(frame.getBoundingClientRect()), queries, counts, elapsedMs: performance.now() - started }; }
    finally { restore.forEach(fn => fn()); }
  });
  await test.info().attach('whole-artboard-ownership-proof', { body: JSON.stringify(result), contentType: 'application/json' });
  expect(result.hit?.metadata.artboard).toBe(design.artboard.id);
  expect(result.hit!.region!.width * result.hit!.region!.height).toBeGreaterThan(100000);
  expect(result.queries).toBeLessThanOrEqual(32000);
});

test('annotations break equal-area artboard ties by position rather than DOM order', async ({ page, design }) => {
  await installShim(page);
  const manifest = await core.readTask(design.project, design.taskId); const ref = manifest.variants[0]!.artboards[1]!;
  const second = core.ArtboardDocumentV1Schema.parse(JSON.parse(Buffer.from(await core.getObject(core.openTask(design.project, design.taskId), ref.object)).toString()));
  const first = structuredClone(design.artboard);
  first.width = second.width = 120; first.height = second.height = 120;
  first.projectData.dcCanvas = { x: 200, y: 100 }; second.projectData.dcCanvas = { x: 0, y: 100 };
  await core.applyTransaction(design.project, { schemaVersion: 1, taskId: design.taskId, baseTaskRevision: 1, operations: [{ type: 'artboard.replace', artboard: first }, { type: 'artboard.replace', artboard: second }] });
  await design.open();
  const secondFrame = page.locator('iframe[title="Preview: Second"]');
  await expect(secondFrame.contentFrame().locator('body')).toHaveAttribute('data-dc-task-revision', '2');
  const left = (await secondFrame.boundingBox())!; const right = (await page.locator('.gjs-frame').boundingBox())!;
  const hit = await page.evaluate(({ left, right }) => (window as unknown as { annotationSurface: AnnotationSurface }).annotationSurface.resolveRegion({ x: left.x, y: left.y + 80, width: right.x + right.width - left.x, height: 10 }), { left, right });
  expect(hit?.metadata.artboard).toBe(second.id);
  expect(hit?.region).toEqual({ x: 0, y: 80, width: 119, height: 10 });
  // Native iframe hits round the trailing half pixel out of its viewport. The
  // tie must use equally safe rectangles, not include a strip with no design hit.
  const edge = await secondFrame.evaluate(element => ({ safe: (element as HTMLIFrameElement).contentDocument!.elementFromPoint(119, 80)?.tagName, outside: (element as HTMLIFrameElement).contentDocument!.elementFromPoint(119.5, 80)?.tagName }));
  expect(edge.safe).toBe('BODY'); expect(edge.outside).toBeUndefined();
});
