import { describe, expect, it } from 'vitest';
import {
  sanitizeComposerIslandHtml,
  sanitizeEmailBodyForIframe,
  sanitizeEmailHtml,
  sanitizeEmailHtmlForIframe,
  sanitizePlainTextRenderedHtml,
  sanitizePluginBodyHtml,
  sanitizeSignatureHtml,
  sanitizeSignatureHtmlForDisplay,
} from '../email-sanitization';
import { scanDeclarations } from '../style-declarations';
import { styleHasExternalUrl, stripExternalCssUrls } from '../email-external-resources';
import { expectLinear } from './helpers/linear-time';

const SANITIZERS: Record<string, (html: string) => string> = {
  sanitizeEmailHtml,
  sanitizeEmailHtmlForIframe,
  sanitizeComposerIslandHtml,
  bodyBlocked: (html) => sanitizeEmailBodyForIframe(html, true).html,
  bodyAllowed: (html) => sanitizeEmailBodyForIframe(html, false).html,
  bodyProxied: (html) => sanitizeEmailBodyForIframe(html, false, 'https://mail.example/api/remote-content/').html,
  sanitizeSignatureHtml,
  sanitizeSignatureHtmlForDisplay,
  sanitizePluginBodyHtml,
  sanitizePlainTextRenderedHtml,
};

const HOSTILE = [
  '<div style="color:red;background:url(javascript:alert(1))">x</div>',
  '<div style="color:red;background:url( \'JavaScript:alert(1)\')">x</div>',
  '<div style="color:red;background:url(vbscript:msgbox(1))">x</div>',
  '<div style="color:red;width:expression(alert(1))">x</div>',
  String.raw`<div style="color:red;width:e\78pression(alert(1))">x</div>`,
  '<div style="color:red;width:expr/**/ession(alert(1))">x</div>',
  String.raw`<span style="color:red;background:url(java\73 cript:alert(1))">x</span>`,
  // A comment opener inside an unquoted url() is part of the address.
  '<div style="color:red;background-image:url(cid:a/*), url(javascript:alert(1))">x</div>',
  // A URL parser drops tabs and line breaks inside the scheme.
  '<div style="color:red;background:url(java&Tab;script:alert(1))">x</div>',
  '<div style="color:red;background:url(java&#10;script:alert(1))">x</div>',
  String.raw`<div style="color:red;background:url(java\9 script:alert(1))">x</div>`,
  '<div style="color:red;background:url(&quot; vbscript:x&quot;)">x</div>',
];

describe('script in style attributes', () => {
  for (const [name, sanitize] of Object.entries(SANITIZERS)) {
    it(`${name} drops it and keeps the rest of the style`, () => {
      for (const input of HOSTILE) {
        const out = sanitize(input);
        expect(out.replace(/\s|&Tab;|&#10;/g, ''), input).not.toMatch(/expression|javascript|vbscript|\\/i);
        if (/style=/.test(out)) expect(out, input).toContain('color:red');
      }
    });
  }

  it('leaves ordinary styles exactly as written', () => {
    const html = '<p style="color: #333; font: 14px/1.4 Arial, sans-serif; background: url(cid:logo) no-repeat">x</p>';
    expect(sanitizeEmailHtml(html)).toBe(html);
  });

  it('keeps the words inside quoted strings, byte for byte', () => {
    for (const html of [
      `<p style="content:'see expression(1)';font-family:'url(javascript:x)'">x</p>`,
      `<p style="font-family:'Expression Sans', 'javascript: the good parts'">x</p>`,
      `<p style="content:'url(vbscript:x)' /* expression( */">x</p>`,
    ]) {
      expect(sanitizeEmailHtml(html), html).toBe(html);
      expect(sanitizeEmailHtmlForIframe(html), html).toBe(html);
      expect(sanitizeSignatureHtml(html), html).toBe(html);
    }
  });
});

describe('script hidden behind a number, a hash or any other character', () => {
  // The same list as the plugin rule's test (plugin-html-styles.test.ts).
  const prefixes = [
    '', ' ', '\t', '#', '##', '1', '9', '.5', '-1', '+1', '1e3', '1e', '1%', '-', '--', '+', '.', String.raw`\\`, String.raw`\31 `,
    '@', '!', '%', '$', '&', '*', ',', ':', '=', '>', '<', '?', '^', '_', '|', '~', '(', ')', '[', ']', '{', '}', '/', '/**/',
    'é', ' ', 'x', 'u', '"', "'", '<!--', '-->',
  ];
  const functions = ['url', 'URL', String.raw`\75 rl`, 'src', 'image-set', 'expression'];
  const attr = (style: string) => style.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  const vectors = ['background-image:url(javascript:alert(1))', 'width:expression(alert(1))'].flatMap((tail) =>
    prefixes.flatMap((prefix) => functions.map((fn) => `a:${prefix}${fn}(x/*);"*/);${tail};"`)),
  );

  for (const [name, sanitize] of Object.entries(SANITIZERS)) {
    it(`${name} drops the review's cases`, () => {
      // After `#url(` or `1url(` the browser reads a plain bracket, so `/*`
      // starts a comment and the declaration after it is live: it must go.
      for (const style of [
        'a:#url(x/*);"*/);background-image:url(javascript:alert(1));"',
        'a:#url(x/*);"*/);width:expression(alert(1));"',
        'a:1url(x/*);"*/);background-image:url(javascript:alert(1));"',
        'a:.5url(x/*);"*/);width:expression(alert(1));"',
      ]) {
        expect(sanitize(`<p style="${attr(style)}">x</p>`), style).not.toMatch(/javascript|expression\(/i);
      }
    });

    it(`${name} drops it`, () => {
      // One element per vector in a single call: each call costs a fresh
      // jsdom document, and the style rule reads every element on its own.
      const div = document.createElement('div');
      div.innerHTML = sanitize(vectors.map((style) => `<p style="${attr(style)}">x</p>`).join(''));
      const kept = div.querySelectorAll(':scope > p');
      expect(kept).toHaveLength(vectors.length);
      vectors.forEach((style, i) => {
        // The words may stay inside a string the browser ignores; read as
        // the browser reads it, no declaration may run them.
        for (const declaration of scanDeclarations(kept[i].getAttribute('style') ?? '')) {
          expect(declaration.urls.join(' '), style).not.toMatch(/javascript:/i);
          expect(declaration.plain, style).not.toMatch(/expression\s*\(/i);
        }
      });
    });
  }
});

/** Newsletter-shaped styles: every sanitizer that keeps a style keeps it byte for byte. */
const NEWSLETTER_STYLES = [
  'mso-line-height-rule:exactly;line-height:120%;font-family:"Segoe UI",\'Helvetica Neue\',Arial,sans-serif',
  'background-color:#ffffff;background-image:linear-gradient(#fff,#eee);padding:0 0 20px 0',
  'font: italic bold 12px/30px Georgia, serif ; color : RED ;',
  "content:'a;b';quotes:'«' '»'",
  'width:calc(100% - 2*10px);max-width:600px!important;-webkit-text-size-adjust:100%;',
  "font-family:'\\5FAE\\8F6F\\96C5\\9ED1';filter:progid:DXImageTransform.Microsoft.gradient(startColorstr='#80000000',endColorstr='#80000000')",
  'color:var(--brand, #333);/* brand colour */border:1px solid #ddd',
  'background:url(cid:hero@mail) no-repeat center / cover',
];

describe('kept styles', () => {
  const keeping: Record<string, (html: string) => string> = {
    sanitizeEmailHtml,
    sanitizeEmailHtmlForIframe,
    sanitizeComposerIslandHtml,
    bodyBlocked: (html) => sanitizeEmailBodyForIframe(html, true).html,
    bodyAllowed: (html) => sanitizeEmailBodyForIframe(html, false).html,
    sanitizeSignatureHtml,
  };
  for (const [name, sanitize] of Object.entries(keeping)) {
    it(`${name} keeps newsletter styles byte for byte`, () => {
      for (const style of NEWSLETTER_STYLES) {
        const div = document.createElement('div');
        div.innerHTML = sanitize(`<div style="${style.replace(/"/g, '&quot;')}">x</div>`);
        expect(div.firstElementChild?.getAttribute('style'), style).toBe(style);
      }
    });
  }
});

/**
 * Inputs built to make a checker backtrack or rescan, as functions of their
 * size. Four times the input may take about four times as long; a pattern
 * with overlapping quantifiers takes about sixteen times, and the ratio
 * catches it on a slow machine as on a fast one (helpers/linear-time).
 */
const PATHOLOGICAL: Record<string, (n: number) => string> = {
  spacesInUrl: (n) => `background:url(${' '.repeat(n)}x)`,
  manyUrls: (n) => Array.from({ length: n / 1000 }, () => `background:url(${' '.repeat(1000)}`).join(';'),
  nestedParensAndQuotes: (n) => `a:${'('.repeat(n / 4)}${'""'.repeat(n / 8)}${'x'.repeat(n / 4)}`,
  openUrls: (n) => 'background:url("a'.repeat(n / 16),
  declarations: (n) => 'color:red;'.repeat(n / 10),
  comments: (n) => '/*'.repeat(n / 2),
  escapes: (n) => String.raw`\41 `.repeat(n / 4),
  expressionSpaces: (n) => `width:expression${' '.repeat(n)}x`,
  scriptSpaces: (n) => `background:url(java${'\t'.repeat(n)}script:x)`,
  // The remote-content blocker's url() reading: a long run of whitespace
  // inside an unclosed url(), between two other characters.
  tabsInUnclosedUrl: (n) => `background:url(a${'\t'.repeat(n)}b`,
};

describe('time on hostile styles', () => {
  const timed: Record<string, (html: string) => string> = {
    sanitizeEmailHtml,
    bodyBlocked: (html) => sanitizeEmailBodyForIframe(html, true).html,
    sanitizePluginBodyHtml,
  };
  for (const [name, style] of Object.entries(PATHOLOGICAL)) {
    it(`${name} stays linear`, () => {
      for (const [label, sanitize] of Object.entries(timed)) {
        // With and without a word that sends the style to the full check.
        for (const prefix of ['', "content:'javascript:';"]) {
          expectLinear(`${name}, ${label}${prefix ? ', full check' : ''}`, (n) => sanitize(`<div style="${(prefix + style(n)).replace(/"/g, '&quot;')}">x</div>`), 20_000);
        }
      }
    }, 120_000);
  }

  it('reads url() in a style for the blocker in linear time', () => {
    expectLinear('styleHasExternalUrl', (n) => styleHasExternalUrl(`background:url(a${'\t'.repeat(n)}b`), 5_000);
    expectLinear('stripExternalCssUrls', (n) => stripExternalCssUrls(`background:url(a${'\t'.repeat(n)}b`), 5_000);
  }, 120_000);
});
