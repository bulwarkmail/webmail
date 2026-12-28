// The checks that keep a mail's resources off the webmail's own origin read
// URLs differently from the browser: they took out every space and control
// character, so `h ttps://../../api/x` looked like a web address and
// `c id:/../x` like a cid: part, where the browser reads both as paths on
// the app's origin and fetches them with the user's cookies. A srcset was
// skipped whole as soon as it held a data: URL, and http:// to the app's
// host (which browsers upgrade to https) wasn't the app's origin
// (security re-check, finding 1).
import { describe, expect, it } from 'vitest';
import { transform, transformStyleAttribute } from 'lightningcss';
import { isAppOriginResourceUrl, withoutAppOriginResources } from '@/lib/email-external-resources';
import { sanitizeEmailBodyForIframe } from '@/lib/email-sanitization';
import { isHttpLinkHref, isOpenableLinkHref } from '@/lib/email-links';
import { parseSrcset } from '@/lib/browser-url';

const ORIGIN = window.location.origin;
const HOST = new URL(ORIGIN).host;
const APP = 'https://webmail.test';

const RELATIVE_IN_DISGUISE = [
  'h ttps://../../../../../../api/session',
  'h\u0001ttps://../../api/session',
  'h\u000bttps://../../api/session',
  'H TTPS://../../api/session',
  'c id:/../../api/session',
  'C ID:/../../api/session',
  'b lob:/../../api/session',
  'B\u0002LOB:/../../api/session',
  'c%20id:/../api/session',
  '%68ttps://../api/session',
];

describe('isAppOriginResourceUrl', () => {
  it.each(RELATIVE_IN_DISGUISE)('reads %j as a path on the app\'s origin', (url) => {
    expect(isAppOriginResourceUrl(url, APP)).toBe(true);
  });

  it.each([
    'http://webmail.test/api/session',
    'HTTP://WEBMAIL.TEST/api/session',
    'https://webmail.test:8443/api/session',
    'http://%77ebmail.test/api/session',
    'https://x@webmail.test/api/session',
    '\n\t https://webmail.test/api',
  ])('takes %j as the app\'s host, whatever the scheme and port', (url) => {
    expect(isAppOriginResourceUrl(url, APP)).toBe(true);
  });

  it.each([
    'https://images.example/a.png',
    'h\tttps://images.example/a.png',
    'cid:part@x',
    'CID:part@x',
    'blob:https://webmail.test/0f3a',
    'data:image/png;base64,AAAA',
    '#frag',
  ])('leaves %j alone', (url) => {
    expect(isAppOriginResourceUrl(url, APP)).toBe(false);
  });
});

describe('srcset candidates', () => {
  it('are parsed as the browser does, a data: URL keeping its commas', () => {
    expect(parseSrcset('/api/a 1x, data:image/png;base64,AA 2x,https://i.example/b.png 3x')).toEqual([
      { url: '/api/a', descriptor: '1x' },
      { url: 'data:image/png;base64,AA', descriptor: '2x' },
      { url: 'https://i.example/b.png', descriptor: '3x' },
    ]);
  });

  for (const [mode, block, proxy] of [['blocked', true, null], ['allowed', false, null], ['proxied', false, `${ORIGIN}/api/remote-content/`]] as const) {
    it(`lose the app-origin candidate next to a data: one (${mode})`, () => {
      const { html } = sanitizeEmailBodyForIframe(
        '<img srcset="/api/a 1x, data:image/png;base64,AAAA 2x"><picture><source srcset="h ttps://../api/b 1x, data:image/png;base64,AAAA 2x"><img alt="p"></picture>',
        block, proxy,
      );
      expect(html).not.toContain('/api/a');
      expect(html).not.toContain('api/b');
    });
  }
});

describe('the sanitizing pass', () => {
  it('takes every disguised app-origin resource out, in every mode', () => {
    const mail = [
      ...RELATIVE_IN_DISGUISE.map((url, i) => `<img id="i${i}" src="${url}">`),
      `<img src="http://${HOST}/api/upgrade">`,
      '<div style="background:url(\'h ttps://../../api/css\')">x</div>',
      '<div style="background:image-set(\'c id:/../api/set\' 1x)">x</div>',
      '<table background="b lob:/../api/table"><tr><td>t</td></tr></table>',
      '<video poster="c id:/../api/poster"><source src="h ttps://../api/video"></video>',
      '<style>.a { background: url("c id:/../../api/sheet") } @font-face { src: url("h ttps://../api/font") }</style>',
    ].join('');
    for (const [block, proxy] of [[true, null], [false, null], [false, `${ORIGIN}/api/remote-content/`]] as const) {
      const { html } = sanitizeEmailBodyForIframe(mail, block, proxy);
      expect(html).not.toMatch(/api\/(session|upgrade|css|set|table|poster|video|sheet|font)/);
    }
  });

  it('also guards the print copy, which goes into the app\'s own page', () => {
    const html = withoutAppOriginResources('<p>x</p><img src="c id:/../api/print"><img srcset="data:image/png;base64,AA 1x, /api/print2 2x">');
    expect(html).not.toContain('api/print');
    expect(html).toContain('<p>x</p>');
  });

  it('keeps the type() of an image-set option, which names no picture', () => {
    const style = 'background-image:image-set("https://cdn.example.com/a.avif" type("image/avif") 1x, "https://cdn.example.com/a.jpg" type("image/jpeg") 1x)';
    const html = withoutAppOriginResources(`<p style='${style}'>x</p>`, ORIGIN);
    const kept = new DOMParser().parseFromString(html, 'text/html').querySelector('p')!.getAttribute('style');
    expect(kept).toBe(style);
  });

  it('takes out an image-set() fed by var(), also when the string comes from a parent', () => {
    const html = withoutAppOriginResources(`<div style='--s:"/api/x"'><p style='background-image:image-set(var(--s) 1x)'>x</p></div>`, ORIGIN);
    expect(html).toContain('background-image:none');
    expect(html).not.toContain('image-set');
  });
});

describe('links', () => {
  it('read a spaced scheme as the relative path it is, so it never opens', () => {
    expect(isHttpLinkHref('h ttps://../../api/x')).toBe(false);
    expect(isOpenableLinkHref('h ttps://../../api/x')).toBe(false);
    expect(isOpenableLinkHref('t el:123')).toBe(false);
    expect(isHttpLinkHref('h\nttps://example.com')).toBe(true);
  });
});

describe('a quoted address that holds an escaped quote and a bracket', () => {
  // `url("\")/../../api/x")` is one string to the browser: `")/../../api/x`,
  // a path on the app's own origin. Judged by a CSS parser that is not ours.
  const loadsOfStyle = (style: string) => (
    transformStyleAttribute({ code: Buffer.from(style), analyzeDependencies: true, errorRecovery: true }).dependencies ?? []
  ).map((dependency) => ('url' in dependency ? dependency.url : dependency.type));
  const loadsOfSheet = (css: string) => (
    transform({ filename: 'mail.css', code: Buffer.from(css), analyzeDependencies: true, errorRecovery: true }).dependencies ?? []
  ).map((dependency) => ('url' in dependency ? dependency.url : dependency.type));
  const attr = (style: string) => style.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const parsed = (html: string) => {
    const div = document.createElement('div');
    div.innerHTML = html;
    return div;
  };
  const MODES = [['blocked', true, null], ['allowed', false, null], ['proxied', false, `${ORIGIN}/api/remote-content/`]] as const;
  const ADDRESSES = [
    String.raw`url("\")/../../../api/x")`,
    String.raw`url("\22 )/../../../api/x")`,
    String.raw`url('\')/../../../api/x')`,
    String.raw`url( "\")/../../../api/x" )`,
    // No escape at all: the bracket inside the string comes first.
    'url(")/../../../api/x")',
    "url(')/../../../api/x')",
    'url(" )/../../../api/x")',
    'url(  ")/../../../api/x"  )',
  ];

  for (const address of ADDRESSES) {
    it(`is taken out of a style attribute: ${address}`, () => {
      expect(loadsOfStyle(`background:${address}`).join(' ')).toContain('api/x');
      for (const [mode, block, proxy] of MODES) {
        const { html } = sanitizeEmailBodyForIframe(`<div style="${attr(`color:red;background:${address}`)}">x</div>`, block, proxy);
        const kept = parsed(html).querySelector('div')?.getAttribute('style') ?? '';
        expect(loadsOfStyle(kept).join(' '), `${mode}: ${kept}`).not.toContain('api/x');
      }
    });

    it(`is taken out of a style sheet: ${address}`, () => {
      for (const [mode, block, proxy] of MODES) {
        const { html } = sanitizeEmailBodyForIframe(`<style>.a{background:${address}} .b{color:red}</style><div class="a">x</div>`, block, proxy);
        const sheet = parsed(html).querySelector('style')?.textContent ?? '';
        expect(loadsOfSheet(sheet).join(' '), `${mode}: ${sheet}`).not.toContain('api/x');
      }
    });

    it(`is taken out of the print copy: ${address}`, () => {
      const html = withoutAppOriginResources(`<div style="${attr(`background:${address}`)}">x</div>`);
      const kept = parsed(html).querySelector('div')?.getAttribute('style') ?? '';
      expect(loadsOfStyle(kept).join(' '), kept).not.toContain('api/x');
    });
  }
});

describe('an @import of a sheet', () => {
  const sheetOf = (html: string) => {
    const div = document.createElement('div');
    div.innerHTML = html;
    return div.querySelector('style')?.textContent ?? '';
  };

  it('is taken out when its quoted address starts with a bracket', () => {
    for (const [mode, block, proxy] of [['blocked', true, null], ['allowed', false, null], ['proxied', false, `${ORIGIN}/api/remote-content/`]] as const) {
      const { html } = sanitizeEmailBodyForIframe('<style>@import url(")/../api/x.css"); .b{color:red}</style><p class="b">x</p>', block, proxy);
      const sheet = sheetOf(html);
      const loads = (transform({ filename: 'mail.css', code: Buffer.from(sheet), analyzeDependencies: true, errorRecovery: true }).dependencies ?? [])
        .map((dependency) => ('url' in dependency ? dependency.url : dependency.type));
      expect(loads.join(' '), `${mode}: ${sheet}`).not.toContain('api/x');
    }
    expect(withoutAppOriginResources('<style>@import url(")/../api/x.css");</style><p>x</p>')).not.toContain('url(")');
  });

  it('is taken out in every mode when it is on the webmail\'s own address, whatever its form', () => {
    for (const [mode, block, proxy] of [['blocked', true, null], ['allowed', false, null], ['proxied', false, `${ORIGIN}/api/remote-content/`]] as const) {
      for (const address of [`"${ORIGIN}/api/x.css"`, `url(${ORIGIN}/api/x.css)`, `url("${ORIGIN}/api/x.css") print`, '"/api/x.css"', 'url(/api/x.css)', '"h ttps://t.example/api/x.css"', '"h ttps:/api/x.css"']) {
        const sheet = sheetOf(sanitizeEmailBodyForIframe(`<style>@import ${address}; .b{color:red}</style><p class="b">x</p>`, block, proxy).html);
        expect(sheet, `${mode}: ${address}`).not.toContain('api/x.css');
        expect(sheet, `${mode}: ${address}`).toMatch(/\.b\s*\{\s*color:\s*red/);
      }
    }
  });

  it('counts as blocked remote content when white space before its address is written as an escape', () => {
    // An escaped line break in a string is a line continuation: the address
    // starts after it.
    for (const address of [String.raw`"\9 https://t.example/x.css"`, String.raw`"\20 https://t.example/x.css"`, String.raw`'\9 //t.example/x.css'`, '"\\\nhttps://t.example/x.css"']) {
      const { html, blockedExternalContent } = sanitizeEmailBodyForIframe(`<style>@import ${address}; .b{color:red}</style><p class="b">x</p>`, true);
      expect(sheetOf(html), address).not.toContain('t.example');
      expect(blockedExternalContent, address).toBe(true);
    }
  });
});
