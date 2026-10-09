import { expect, it } from 'vitest';
import { service } from './fixture.js';
it('serves production Studio and its local bundle only to the authenticated browser', async () => {
  const s = await service(); const browser = await s.browser(); const headers = { cookie: browser.cookie };
  const page = await fetch(`${s.origin}/studio`, { headers });
  expect(page.status).toBe(200);
  const html = await page.text();
  expect(html).toContain('<div id="root"></div>');
  const script = html.match(/src="(\/studio-assets\/assets\/[^" ]+\.js)"/)?.[1];
  expect(script).toBeDefined();
  const bundle = await fetch(s.origin + script!, { headers });
  expect(bundle.status).toBe(200); expect(bundle.headers.get('content-type')).toContain('javascript');
  expect(await bundle.text()).toContain('DesignCanvas');
  expect((await fetch(s.origin + script!)).status).toBe(401);
  expect((await fetch(`${s.origin}/studio-assets/assets/..%2f..%2fpackage.json`, { headers })).status).toBe(404);
  expect(page.headers.get('content-security-policy')).toContain("script-src 'self'");
});
