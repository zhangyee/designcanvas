import { test, expect } from '@playwright/test';
import { build } from 'vite';
import { resolve } from 'node:path';
import type { Region, RegionBudget } from '../src/annotations/hit-test.js';

type Geometry = typeof import('../src/annotations/hit-test.js') & typeof import('../src/annotations/editor-chrome.js');
let geometryScript: string;
test.beforeAll(async () => {
  const result = await build({ configFile: false, logLevel: 'silent', build: { write: false, minify: false, lib: { entry: resolve('packages/studio/e2e/annotation-geometry-entry.ts'), name: 'annotationGeometry', formats: ['iife'] } } });
  const output = Array.isArray(result) ? result[0]! : result;
  if (!('output' in output)) throw new Error('Expected a geometry test bundle');
  const chunk = output.output.find(item => item.type === 'chunk');
  if (!chunk) throw new Error('Missing geometry test bundle');
  geometryScript = chunk.code;
});

const examples = [
  { name: 'outside-bbox ownership', size: 14, requested: { x: 98, y: 106, width: 4, height: 2 }, witness: { x: 98.25, y: 106.25, width: 0.5, height: 1.5 }, minimumArea: 0.75 },
  { name: 'outside-bbox narrow strip', size: 14, requested: { x: 98.5, y: 106, width: 1.5, height: 2 }, witness: { x: 98.5, y: 106.25, width: 0.25, height: 1.5 }, minimumArea: 0.375 },
  { name: 'guard against an unsafe request halo', size: 14, requested: { x: 98.5, y: 106, width: 0.5, height: 2 }, witness: { x: 98.5, y: 106.25, width: 0.25, height: 1.5 }, minimumArea: 0.375 },
  { name: 'global coarse-fine maximum', size: 100, requested: { x: 98, y: 100, width: 4, height: 2 }, witness: { x: 98.25, y: 100.25, width: 3.5, height: 1.5 }, minimumArea: 5.25 },
];

for (const example of examples) test(`annotations geometry preserves ${example.name}`, async ({ page }) => {
  await page.setContent(`<style>body{margin:0}iframe{position:absolute;left:0;top:0;width:400px;height:400px;border:0}.chrome{position:absolute;left:100px;top:100px;width:${example.size}px;height:${example.size}px;border-radius:50%;background:red}</style><iframe srcdoc="<body style='margin:0;background:white'></body>"></iframe><div class="chrome"></div>`);
  await expect(page.locator('iframe').contentFrame().locator('body')).toBeAttached();
  await page.addScriptTag({ content: geometryScript });
  const result = await page.evaluate(({ requested, witness }) => {
    const geometry = (window as unknown as { annotationGeometry: Geometry }).annotationGeometry;
    const frame = document.querySelector('iframe')!;
    const chrome = document.querySelector('.chrome')!;
    const owned = (x: number, y: number) => document.elementFromPoint(x, y) === frame;
    const unsafe = (rect: Region | undefined) => {
      if (!rect) return;
      const nx = Math.ceil(rect.width / 0.05); const ny = Math.ceil(rect.height / 0.05);
      for (let row = 0; row <= ny; row++) for (let col = 0; col <= nx; col++) {
        const x = rect.x + rect.width * col / nx; const y = rect.y + rect.height * row / ny;
        if (!owned(x, y)) return { x, y };
      }
    };
    let queries = 0;
    const documents = [document, frame.contentDocument!];
    const restore = documents.map(doc => {
      const original = doc.elementFromPoint; const originalAll = doc.elementsFromPoint;
      doc.elementFromPoint = function (x, y) { queries++; return original.call(this, x, y); };
      doc.elementsFromPoint = function (x, y) { queries++; return originalAll.call(this, x, y); };
      return () => { doc.elementFromPoint = original; doc.elementsFromPoint = originalAll; };
    });
    const budget: RegionBudget = { remaining: 32000, exhausted: false };
    let hit: Region | undefined; const started = performance.now();
    try { hit = geometry.visibleRegion(frame, requested, budget); }
    finally { restore.forEach(fn => fn()); }
    const elapsedMs = performance.now() - started;
    return { hit, queries, elapsedMs, exhausted: budget.exhausted, invalid: unsafe(hit), witnessInvalid: unsafe(witness), outsideHit: chrome.contains(document.elementFromPoint(99.1, 106)), repeated: geometry.visibleRegion(frame, requested) };
  }, example);
  await test.info().attach('ownership-proof', { body: JSON.stringify(result), contentType: 'application/json' });
  expect(result.witnessInvalid).toBeUndefined();
  if (example.size === 14) expect(result.outsideHit).toBe(true);
  expect.soft(result.hit).toBeDefined();
  expect.soft(result.invalid).toBeUndefined();
  expect.soft((result.hit?.width ?? 0) * (result.hit?.height ?? 0)).toBeGreaterThanOrEqual(example.minimumArea);
  expect(result.queries).toBeLessThanOrEqual(32000);
  expect(result.exhausted).toBe(false);
  expect(result.repeated).toEqual(result.hit);
  if (result.hit) {
    expect(result.hit.x).toBeGreaterThanOrEqual(example.requested.x);
    expect(result.hit.y).toBeGreaterThanOrEqual(example.requested.y);
    expect(result.hit.x + result.hit.width).toBeLessThanOrEqual(example.requested.x + example.requested.width);
    expect(result.hit.y + result.hit.height).toBeLessThanOrEqual(example.requested.y + example.requested.height);
    if (example.name === 'guard against an unsafe request halo') expect(result.hit.x + result.hit.width).toBeLessThanOrEqual(98.75);
  }
});

test('annotations geometry matches an exhaustive native-ownership oracle across competing rectangles', async ({ page }) => {
  await page.setContent('<style>body{margin:0}iframe{position:absolute;left:0;top:0;width:400px;height:400px;border:0}.chrome{position:absolute;left:100px;top:100px;width:14px;height:14px;border-radius:50%;background:red}</style><iframe srcdoc="<body></body>"></iframe><div class="chrome"></div>');
  await expect(page.locator('iframe').contentFrame().locator('body')).toBeAttached();
  await page.addScriptTag({ content: geometryScript });
  const results = await page.evaluate(() => {
    const geometry = (window as unknown as { annotationGeometry: Geometry }).annotationGeometry;
    const frame = document.querySelector('iframe')!;
    return [{ x: 98, y: 98, width: 6, height: 6 }, { x: 98, y: 104, width: 6, height: 6 }, { x: 96, y: 99, width: 8, height: 4 }].map(requested => {
      // Independent exhaustive oracle: every 0.25px cell has nine real native
      // probes; enumerate every rectangle with a summed-area rejection table.
      // Production uses neither a full raster nor rectangle enumeration.
      const left = requested.x - 0.25; const top = requested.y - 0.25;
      const columns = requested.width * 4 + 2; const rows = requested.height * 4 + 2;
      const stride = columns + 1; const sum = new Int32Array(stride * (rows + 1));
      for (let row = 0; row < rows; row++) for (let col = 0; col < columns; col++) {
        let rejected = 0;
        for (let dy = 0; dy <= 2; dy++) for (let dx = 0; dx <= 2; dx++) if (document.elementFromPoint(left + col * 0.25 + dx * 0.125, top + row * 0.25 + dy * 0.125) !== frame) rejected = 1;
        const index = (row + 1) * stride + col + 1;
        sum[index] = rejected + sum[index - 1]! + sum[index - stride]! - sum[index - stride - 1]!;
      }
      const candidates: Region[] = [];
      for (let y0 = 0; y0 < rows; y0++) for (let y1 = y0 + 3; y1 <= rows; y1++) for (let x0 = 0; x0 < columns; x0++) for (let x1 = x0 + 3; x1 <= columns; x1++) {
        const rejected = sum[y1 * stride + x1]! - sum[y0 * stride + x1]! - sum[y1 * stride + x0]! + sum[y0 * stride + x0]!;
        if (rejected) continue;
        const x = Math.max(requested.x, left + (x0 + 1) * 0.25); const y = Math.max(requested.y, top + (y0 + 1) * 0.25);
        const right = Math.min(requested.x + requested.width, left + (x1 - 1) * 0.25); const bottom = Math.min(requested.y + requested.height, top + (y1 - 1) * 0.25);
        if (right > x && bottom > y) candidates.push({ x, y, width: right - x, height: bottom - y });
      }
      candidates.sort((a, b) => b.width * b.height - a.width * a.height || a.y - b.y || a.x - b.x || a.width - b.width || a.height - b.height);
      return { requested, expected: candidates[0], actual: geometry.visibleRegion(frame, requested) };
    });
  });
  for (const result of results) expect(result.actual, JSON.stringify(result.requested)).toEqual(result.expected);
});

test('annotations geometry checks boundary length rather than rasterizing growing clear area', async ({ page }) => {
  await page.setContent('<style>body{margin:0}iframe{position:absolute;left:0;top:0;width:800px;height:600px;border:0}.chrome{position:absolute;left:100px;top:100px;width:14px;height:14px;border-radius:50%;background:red}</style><iframe srcdoc="<body></body>"></iframe><div class="chrome"></div>');
  await expect(page.locator('iframe').contentFrame().locator('body')).toBeAttached();
  await page.addScriptTag({ content: geometryScript });
  const results = await page.evaluate(() => {
    const geometry = (window as unknown as { annotationGeometry: Geometry }).annotationGeometry;
    const frame = document.querySelector('iframe')!;
    let queries = 0;
    const restore = [document, frame.contentDocument!].map(doc => {
      const original = doc.elementFromPoint; const originalAll = doc.elementsFromPoint;
      doc.elementFromPoint = function (x, y) { queries++; return original.call(this, x, y); };
      doc.elementsFromPoint = function (x, y) { queries++; return originalAll.call(this, x, y); };
      return () => { doc.elementFromPoint = original; doc.elementsFromPoint = originalAll; };
    });
    try { return [1, 2].map(scale => {
      queries = 0; const start = performance.now(); const requested = { x: 0, y: 0, width: 400 * scale, height: 300 * scale };
      const hit = geometry.visibleRegion(frame, requested);
      return { hit, queries, elapsedMs: performance.now() - start, requested };
    }); } finally { restore.forEach(fn => fn()); }
  });
  await test.info().attach('boundary-complexity', { body: JSON.stringify(results), contentType: 'application/json' });
  for (const result of results) {
    expect(result.hit).toBeDefined();
    expect(result.hit!.width * result.hit!.height).toBeGreaterThan(result.requested.width * result.requested.height / 2);
    expect(result.queries).toBeLessThanOrEqual(32000);
  }
  expect(results[1]!.queries).toBeLessThanOrEqual(results[0]!.queries * 2 + 128);
});

test('annotations geometry accounts native hits across documents and shared frame budgets', async ({ page }) => {
  await page.setContent(`<style>body{margin:0}iframe{position:absolute;left:0;top:0;width:400px;height:400px;border:0}iframe+iframe{left:400px}</style><iframe srcdoc="<body><div style='position:fixed;inset:0'>Design</div></body>"></iframe><iframe srcdoc="<body><div style='position:fixed;inset:0'>Design</div></body>"></iframe>`);
  await expect(page.locator('iframe').nth(1).contentFrame().locator('body')).toBeAttached();
  await page.addScriptTag({ content: geometryScript });
  const result = await page.evaluate(() => {
    const geometry = (window as unknown as { annotationGeometry: Geometry }).annotationGeometry;
    const frames = Array.from(document.querySelectorAll('iframe'));
    const docs = [document, ...frames.map(frame => frame.contentDocument!)];
    let queries = 0;
    const restore = docs.map(doc => {
      const original = doc.elementFromPoint; const originalAll = doc.elementsFromPoint;
      doc.elementFromPoint = function (x, y) { queries++; return original.call(this, x, y); };
      doc.elementsFromPoint = function (x, y) { queries++; return originalAll.call(this, x, y); };
      return () => { doc.elementFromPoint = original; doc.elementsFromPoint = originalAll; };
    });
    try {
      const requested = { x: 100, y: 100, width: 4, height: 2 };
      geometry.visibleRegion(frames[0]!, requested);
      const limit = queries; queries = 0;
      const budget = { remaining: limit, exhausted: false };
      const first = geometry.visibleRegion(frames[0]!, requested, budget);
      const second = geometry.visibleRegion(frames[1]!, { ...requested, x: 500 }, budget);
      return { first, second, budget, queries, limit };
    } finally { restore.forEach(fn => fn()); }
  });
  expect(result.first).toEqual({ x: 100, y: 100, width: 4, height: 2 });
  expect(result.second).toBeUndefined(); expect(result.budget.exhausted).toBe(true);
  expect(result.queries).toBe(result.limit); expect(result.budget.remaining).toBe(0);
});

test('annotations geometry cannot return a coarse candidate after its shared proof budget is depleted', async ({ page }) => {
  await page.setContent('<style>body{margin:0}iframe{position:absolute;left:0;top:0;width:400px;height:400px;border:0}.chrome{position:absolute;left:100px;top:100px;width:100px;height:100px;border-radius:50%;background:red}</style><iframe srcdoc="<body></body>"></iframe><div class="chrome"></div>');
  await expect(page.locator('iframe').contentFrame().locator('body')).toBeAttached();
  await page.addScriptTag({ content: geometryScript });
  const result = await page.evaluate(() => {
    const geometry = (window as unknown as { annotationGeometry: Geometry }).annotationGeometry;
    const budget = { remaining: 2, exhausted: false };
    return { hit: geometry.visibleRegion(document.querySelector('iframe')!, { x: 98, y: 100, width: 4, height: 2 }, budget), budget };
  });
  expect(result.hit).toBeUndefined();
  expect(result.budget.exhausted).toBe(true);
});

for (const mask of ['element', 'body', 'html'] as const) test(`annotations geometry confines fully ${mask}-masked chrome proof to local support`, async ({ page }) => {
  test.setTimeout(90000);
  await page.setContent('<style>body{margin:0}iframe{position:absolute;left:0;top:0;width:800px;height:600px;border:0}</style><iframe srcdoc="<body style=\'margin:0;background:white\'></body>"></iframe>');
  await expect(page.locator('iframe').contentFrame().locator('body')).toBeAttached();
  await page.addScriptTag({ content: geometryScript });
  const results = await page.evaluate(mask => {
    const geometry = (window as unknown as { annotationGeometry: Geometry }).annotationGeometry;
    const frame = document.querySelector('iframe')!; const inner = frame.contentDocument!;
    const chrome = inner.createElement('div'); chrome.style.cssText = 'position:fixed;left:220px;top:160px;width:14px;height:14px;border-radius:50%;background:red'; inner.body.append(chrome);
    geometry.registerEditorChrome(inner, [chrome]);
    const css = 'position:fixed;left:219px;top:159px;width:17px;height:17px;background:white;z-index:2147483647';
    if (mask === 'element') { const cover = inner.createElement('div'); cover.style.cssText = css; inner.body.append(cover); }
    else { const style = inner.createElement('style'); style.textContent = `${mask}::after{content:"";${css}}`; inner.head.append(style); }
    const owned = (x: number, y: number) => {
      const top = inner.elementFromPoint(x, y);
      return document.elementFromPoint(x, y) === frame && !!top && !chrome.contains(top);
    };
    const requests = [20, 30, 200].map(size => ({ x: 227 - size / 2, y: 167 - size / 2, width: size, height: size }));
    requests.push({ x: 500, y: 300, width: 200, height: 200 });
    return requests.map(requested => {
      const budget = geometry.createRegionBudget(); let queries = 0;
      const restore = [document, inner].map(doc => {
        const original = doc.elementFromPoint; const originalAll = doc.elementsFromPoint;
        doc.elementFromPoint = function (x, y) { queries++; return original.call(this, x, y); };
        doc.elementsFromPoint = function (x, y) { queries++; return originalAll.call(this, x, y); };
        return () => { doc.elementFromPoint = original; doc.elementsFromPoint = originalAll; };
      });
      let hit: Region | undefined; const started = performance.now();
      try { hit = geometry.visibleRegion(frame, requested, budget); } finally { restore.forEach(fn => fn()); }
      const elapsedMs = performance.now() - started;
      // Independent native oracle, including the requested halo. The two small
      // requests cover all support; scan the 200px request too for the DOM mask.
      let invalid: { x: number; y: number } | undefined;
      if (requested.width <= 30 || (mask === 'element' && requested.x < 500)) {
        for (let y = requested.y - 0.25; y <= requested.y + requested.height + 0.25 && !invalid; y += 0.125) for (let x = requested.x - 0.25; x <= requested.x + requested.width + 0.25; x += 0.125) if (!owned(x, y)) { invalid = { x, y }; break; }
      }
      const limitedBudget = { remaining: queries - 1, exhausted: false };
      const limited = geometry.visibleRegion(frame, requested, limitedBudget);
      return { requested, hit, budget, queries, elapsedMs, invalid, limited, limitedExhausted: limitedBudget.exhausted, repeated: geometry.visibleRegion(frame, requested) };
    });
  }, mask);
  await test.info().attach('local-mask-support-proof', { body: JSON.stringify(results), contentType: 'application/json' });
  for (const result of results) {
    expect.soft(result.invalid).toBeUndefined();
    expect.soft(result.hit).toEqual(result.requested);
    expect.soft(result.budget.exhausted).toBe(false);
    expect(result.queries).toBeLessThanOrEqual(32000);
    expect(result.budget.remaining).toBe(32000 - result.queries);
    expect(result.repeated).toEqual(result.hit);
    expect(result.limited).toBeUndefined(); expect(result.limitedExhausted).toBe(true);
  }
  // The same local chrome support cannot turn growing clear area into 2D work.
  expect(results[1]!.queries).toBeLessThanOrEqual(results[0]!.queries + 256);
  expect(results[2]!.queries).toBeLessThanOrEqual(results[0]!.queries + 256);
  expect(results[3]!.queries).toBeLessThan(results[0]!.queries);
});

for (const mask of ['element', 'body', 'html'] as const) test(`annotations geometry matches the native maximum around partial ${mask}-masked support`, async ({ page }) => {
  await page.setContent('<style>body{margin:0}iframe{position:absolute;left:0;top:0;width:400px;height:400px;border:0}</style><iframe srcdoc="<body style=\'margin:0;background:white\'></body>"></iframe>');
  await expect(page.locator('iframe').contentFrame().locator('body')).toBeAttached();
  await page.addScriptTag({ content: geometryScript });
  const results = await page.evaluate(mask => {
    const geometry = (window as unknown as { annotationGeometry: Geometry }).annotationGeometry;
    const frame = document.querySelector('iframe')!; const inner = frame.contentDocument!;
    const chrome = inner.createElement('div'); chrome.style.cssText = 'position:fixed;left:220px;top:160px;width:14px;height:14px;border-radius:50%;background:red'; inner.body.append(chrome);
    geometry.registerEditorChrome(inner, [chrome]);
    const css = 'position:fixed;left:220.5px;top:158px;width:20px;height:20px;background:white;z-index:2147483647';
    if (mask === 'element') { const cover = inner.createElement('div'); cover.style.cssText = css; inner.body.append(cover); }
    else { const style = inner.createElement('style'); style.textContent = `${mask}::after{content:"";${css}}`; inner.head.append(style); }
    return [{ x: 218, y: 166, width: 4, height: 2 }, { x: 218, y: 158, width: 6, height: 6 }, { x: 216, y: 159, width: 8, height: 4 }].map(requested => {
      // Exhaust every possible guarded rectangle using independent native hits.
      const left = requested.x - 0.25; const top = requested.y - 0.25;
      const columns = requested.width * 4 + 2; const rows = requested.height * 4 + 2;
      const stride = columns + 1; const sum = new Int32Array(stride * (rows + 1));
      for (let row = 0; row < rows; row++) for (let col = 0; col < columns; col++) {
        let rejected = 0;
        for (let dy = 0; dy <= 2; dy++) for (let dx = 0; dx <= 2; dx++) if (chrome.contains(inner.elementFromPoint(left + col * 0.25 + dx * 0.125, top + row * 0.25 + dy * 0.125))) rejected = 1;
        const index = (row + 1) * stride + col + 1;
        sum[index] = rejected + sum[index - 1]! + sum[index - stride]! - sum[index - stride - 1]!;
      }
      const candidates: Region[] = [];
      for (let y0 = 0; y0 < rows; y0++) for (let y1 = y0 + 3; y1 <= rows; y1++) for (let x0 = 0; x0 < columns; x0++) for (let x1 = x0 + 3; x1 <= columns; x1++) {
        const rejected = sum[y1 * stride + x1]! - sum[y0 * stride + x1]! - sum[y1 * stride + x0]! + sum[y0 * stride + x0]!;
        if (rejected) continue;
        const x = Math.max(requested.x, left + (x0 + 1) * 0.25); const y = Math.max(requested.y, top + (y0 + 1) * 0.25);
        const right = Math.min(requested.x + requested.width, left + (x1 - 1) * 0.25); const bottom = Math.min(requested.y + requested.height, top + (y1 - 1) * 0.25);
        if (right > x && bottom > y) candidates.push({ x, y, width: right - x, height: bottom - y });
      }
      candidates.sort((a, b) => b.width * b.height - a.width * a.height || a.y - b.y || a.x - b.x || a.width - b.width || a.height - b.height);
      return { requested, expected: candidates[0], actual: geometry.visibleRegion(frame, requested), repeated: geometry.visibleRegion(frame, requested) };
    });
  }, mask);
  for (const result of results) {
    expect(result.actual, JSON.stringify(result.requested)).toEqual(result.expected);
    expect(result.repeated).toEqual(result.actual);
  }
});

test('annotations geometry keeps separated masked tools as separate local support domains', async ({ page }) => {
  await page.setContent('<style>body{margin:0}iframe{position:absolute;left:0;top:0;width:800px;height:600px;border:0}</style><iframe srcdoc="<body style=\'margin:0;background:white\'></body>"></iframe>');
  await expect(page.locator('iframe').contentFrame().locator('body')).toBeAttached();
  await page.addScriptTag({ content: geometryScript });
  const result = await page.evaluate(() => {
    const geometry = (window as unknown as { annotationGeometry: Geometry }).annotationGeometry;
    const frame = document.querySelector('iframe')!; const inner = frame.contentDocument!;
    for (const x of [220, 340]) {
      const chrome = inner.createElement('div'); chrome.style.cssText = `position:fixed;left:${x}px;top:160px;width:14px;height:14px;border-radius:50%;background:red`; inner.body.append(chrome);
      geometry.registerEditorChrome(inner, [chrome]);
      const cover = inner.createElement('div'); cover.style.cssText = `position:fixed;left:${x - 1}px;top:159px;width:17px;height:17px;background:white;z-index:2147483647`; inner.body.append(cover);
    }
    const budget = geometry.createRegionBudget(); const requested = { x: 210, y: 155, width: 160, height: 28 };
    return { requested, hit: geometry.visibleRegion(frame, requested, budget), budget };
  });
  expect(result.hit).toEqual(result.requested);
  expect(result.budget.exhausted).toBe(false);
});
