import { expect, it } from 'vitest';
import * as core from '../src/index.js';
import { elements } from './html-fixture.js';

it.each([
  '<script>fetch("https://remote.test")</script>',
  '<img onclick="alert(1)" src="https://remote.test/a.png">',
  '<a href="java&#x09;script:alert(1)" target="_top">Link</a>',
  '<iframe src="data:text/html,&lt;script&gt;alert(1)&lt;/script&gt;"></iframe>',
  '<form action="/api/delete"><button formaction="/api/delete">Send</button></form>',
  '<svg><script>alert(1)</script><foreignObject><iframe src="https://remote.test"></iframe></foreignObject><use href="https://remote.test/a.svg#x"></use></svg>',
  '<meta http-equiv="refresh" content="0;url=https://remote.test"><base href="https://remote.test"><link rel="stylesheet" href="https://remote.test/a.css">',
  '<object data="https://remote.test"></object><embed src="https://remote.test"><video poster="https://remote.test"><source src="https://remote.test"></video>',
])('removes executable and network content through import and projection: %s', html => {
  const document = core.importArtboardHtml({ html, name: 'Safe', semanticSlot: 'safe', width: 800, height: 600 });
  const output = core.projectArtboard(document);
  const nodes = elements(output);
  expect(nodes.some(node => ['script', 'iframe', 'form', 'object', 'embed', 'link', 'base', 'foreignObject', 'use', 'video', 'source'].includes(node.tagName))).toBe(false);
  for (const node of nodes) for (const attr of node.attrs) {
    expect(attr.name.startsWith('on')).toBe(false);
    expect(['action', 'formaction', 'target', 'srcdoc'].includes(attr.name)).toBe(false);
    if (['href', 'src', 'poster', 'data'].includes(attr.name)) expect(attr.value).not.toMatch(/remote\.test|javascript|data:text\/html/);
  }
});

it('uses the CSS parser to remove escaped remote URLs, imports, image-set and executable values', () => {
  const html = '<style>@import "https://remote.test/a.css";.x{background:url(https://remote.test/a);--bad:u\\72l(https://remote.test/b);cursor:image-set("https://remote.test/c" 1x);width:expression(alert(1));behavior:url(/api/run);color:#123456;gap:7.375px}</style><div class="x" style="background:url(//remote.test/a);padding:3.125px">Text</div>';
  const output = core.projectArtboard(core.importArtboardHtml({ html, name: 'CSS', semanticSlot: 'css', width: 800, height: 600 }));
  expect(output).not.toMatch(/remote\.test|@import|expression|behavior|image-set/);
  expect(output).toContain('color:#123456;gap:7.375px');
  expect(output).toContain('padding:3.125px');
});

it('allows only task-object resource URLs and safe raster data, without authorizing paths or arbitrary service routes', () => {
  const hash = 'a'.repeat(64);
  const html = `<img src="/assets/${hash}"><img src="data:image/png;base64,aGVsbG8="><img src="/api/secret"><img src="../private.png"><img src="file:///private.png"><img src="/assets/${hash}/../secret"><img src="data:image/svg+xml,&lt;svg&gt;"><img srcset="https://remote.test/a 1x">`;
  const output = core.projectArtboard(core.importArtboardHtml({ html, name: 'Assets', semanticSlot: 'assets', width: 800, height: 600 }));
  expect(elements(output).filter(node => node.tagName === 'img').flatMap(node => node.attrs.filter(attr => attr.name === 'src').map(attr => attr.value))).toEqual([`/assets/${hash}`, 'data:image/png;base64,aGVsbG8=']);
  expect(elements(output).some(node => node.attrs.some(attr => attr.name === 'srcset'))).toBe(false);
});

it('sanitizes canonical components and raw HTML content again rather than trusting only import', () => {
  const document = core.importArtboardHtml({ html: '<div>Safe</div>', name: 'Safe', semanticSlot: 'safe', width: 1, height: 1 });
  const root = (document.projectData.pages as { component: { components: { attributes: Record<string, string>; content: string; components: unknown[] }[] } }[])[0]!.component.components[0]!;
  root.attributes.onclick = 'alert(1)'; root.content = '<script>alert(1)</script>Safe'; root.components = [];
  expect(elements(core.projectArtboard(document)).some(node => node.tagName === 'script' || node.attrs.some(attr => attr.name === 'onclick' || attr.value.includes('remote.test')))).toBe(false);
});
it('blocks escaped SVG paint URL fetches and preserves local SVG references', () => {
  const fragment = core.sanitizeDesignHtml('<svg><path fill="u\\72l(https://remote.test/a)" stroke="url(#paint)" d="M1 2"></path></svg>');
  const attrs = fragment.components[0]!.components![0]!.attributes!;
  expect(attrs.fill).toBeUndefined(); expect(attrs.stroke).toBe('url(#paint)');
});
