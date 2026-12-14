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
      for (const tail of ['background-image:url(javascript:alert(1))', 'width:expression(alert(1))']) {
        for (const prefix of prefixes) {
          for (const fn of functions) {
            const style = `a:${prefix}${fn}(x/*);"*/);${tail};"`;
            // The words may stay inside a string the browser ignores; read as
            // the browser reads it, no declaration may run them.
            const div = document.createElement('div');
            div.innerHTML = sanitize(`<p style="${attr(style)}">x</p>`);
            const kept = div.firstElementChild?.getAttribute('style') ?? '';
            for (const declaration of scanDeclarations(kept)) {
              expect(declaration.urls.join(' '), style).not.toMatch(/javascript:/i);
              expect(declaration.plain, style).not.toMatch(/expression\s*\(/i);
            }
          }
        }
      }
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
 * Inputs built to make a checker backtrack or rescan: 200 kB each. Every one
 * must pass every sanitizer in well under the time a regular expression
 * with overlapping quantifiers needs (about a minute for the first one).
 */
const PATHOLOGICAL: Record<string, string> = {
  spacesInUrl: `background:url(${' '.repeat(200_000)}x)`,
  manyUrls: Array.from({ length: 200 }, () => `background:url(${' '.repeat(1000)}`).join(';'),
  nestedParensAndQuotes: `a:${'('.repeat(50_000)}${'""'.repeat(25_000)}${'x'.repeat(50_000)}`,
  openUrls: 'background:url("a'.repeat(12_000),
  declarations: 'color:red;'.repeat(20_000),
  comments: '/*'.repeat(100_000),
  escapes: String.raw`\41 `.repeat(50_000),
  expressionSpaces: `width:expression${' '.repeat(200_000)}x`,
  scriptSpaces: `background:url(java${'\t'.repeat(200_000)}script:x)`,
};

describe('time on hostile styles', () => {
  const timed: Record<string, (html: string) => string> = {
    sanitizeEmailHtml,
    bodyBlocked: (html) => sanitizeEmailBodyForIframe(html, true).html,
    sanitizePluginBodyHtml,
  };
  for (const [name, style] of Object.entries(PATHOLOGICAL)) {
    it(`${name} stays linear`, () => {
      // With and without a word that sends the style to the full check.
      for (const variant of [style, `content:'javascript:';${style}`]) {
        const html = `<div style="${variant.replace(/"/g, '&quot;')}">x</div>`;
        for (const sanitize of Object.values(timed)) {
          const started = performance.now();
          sanitize(html);
          expect(performance.now() - started).toBeLessThan(1500);
        }
      }
    }, 30_000);
  }
});
