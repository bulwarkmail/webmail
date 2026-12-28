/**
 * Text from a mail reaches these helpers every time a message is opened.
 * Each must take time linear in its input: four times the input, at most
 * about four times the time. A pattern that rescans a run of characters
 * (`[ ]+$` inside a long value) takes about sixteen times as long, and
 * the ratio fails it on a slow machine as on a fast one.
 */
import { describe, expect, it } from 'vitest';
import { expectLinear } from './helpers/linear-time';
import { browserUrlInput, parseSrcset } from '../browser-url';
import { sanitizeEmailBodyForIframe } from '../email-sanitization';
import { stripExternalCssUrls, stripExternalStyleSheetCss, withoutAppOriginResources } from '../email-external-resources';
import { cssReferences } from '../style-declarations';
import { stripMessageIdBrackets } from '../email-threading';
import { htmlToReadableText } from '../html-to-readable-text';
import { stripPlainTextQuotes } from '../quote-collapse';
import { releaseFixedWidthTables } from '../email-fit-width';
import { hasAlignedAuthenticationPass, topAuthenticationResultsOnReceipt } from '../email-headers';
import { isHtmlBodyEffectivelyEmpty } from '../html-empty-body';
import { deliveryAddresses } from '../reply-identity';
import { parseUnsubscribeUrls } from '../validation';
import { parseSioLabelMarking } from '../classification/labels';

const spaces = (n: number) => ' '.repeat(n);

describe('time on the message path', () => {
  it('reads an address with a long run of spaces inside', () => {
    expectLinear('browserUrlInput', (n) => browserUrlInput(`a${spaces(n)}b`), 10_000);
    expectLinear('parseSrcset', (n) => parseSrcset(`a${','.repeat(n)}b, c 2x`), 10_000);
  });

  it('sanitizes a message whose addresses hold long runs of spaces', () => {
    for (const [label, html] of [
      ['img src', (n: number) => `<img src="a${spaces(n)}b">`],
      ['a href', (n: number) => `<a href="a${spaces(n)}b">x</a>`],
      ['style url', (n: number) => `<div style="background:url(a${spaces(n)}b)">x</div>`],
    ] as const) {
      expectLinear(`${label}, remote allowed`, (n) => sanitizeEmailBodyForIframe(html(n), false), 10_000);
      expectLinear(`${label}, remote blocked`, (n) => sanitizeEmailBodyForIframe(html(n), true), 10_000);
    }
  }, 120_000);

  it('reads message ids, text lines and widths', () => {
    expectLinear('stripMessageIdBrackets', (n) => stripMessageIdBrackets(`<a${'>'.repeat(n)}b>`), 10_000);
    expectLinear('htmlToReadableText', (n) => htmlToReadableText(`<pre>a${spaces(n)}b</pre>`), 10_000);
    expectLinear('stripPlainTextQuotes', (n) => stripPlainTextQuotes(`b${spaces(n)}c\n\nOn Monday, Ann wrote:\n> quoted`), 10_000);
    expectLinear('releaseFixedWidthTables', (n) => {
      const doc = document.implementation.createHTMLDocument('');
      // jsdom has no layout: a body width makes the tables get read.
      Object.defineProperty(doc.body, 'clientWidth', { value: 600 });
      doc.body.innerHTML = `<table width="${'1'.repeat(n)}x"><tr><td>x</td></tr></table>`;
      releaseFixedWidthTables(doc);
    }, 10_000);
    expectLinear('sender domain', (n) => hasAlignedAuthenticationPass(
      { dmarc: { result: 'pass' } } as never,
      `a@${'a.'.repeat(n)}<`,
    ), 10_000);
    // A comment in a comment in a comment, in the line of a server whose results count.
    expectLinear('nested comments in a Received line', (n) => topAuthenticationResultsOnReceipt(
      [`from a.example ${'('.repeat(n)}x${')'.repeat(n)} by mx.example with ESMTPS; Mon, 14 Dec 2026 10:00:00 +0000`],
      ['mx.example; dkim=pass header.d=a.example'],
      ['mx.example'],
    ), 4_000);
  }, 120_000);
});

describe('escapes in a string that stops at a line break', () => {
  // A pattern that can read `\` + character two ways tries every split when
  // the string never closes: twice the time for each escape more. The steps
  // are small enough that such a pattern fails here in a second, not hours.
  const style = (n: number) => `background:image-set("${String.raw`\5c x`.repeat(n)}\n)`;
  const timed = (run: () => void) => {
    const started = performance.now();
    run();
    return performance.now() - started;
  };

  it('costs the same per escape, however many there are', () => {
    for (const blocked of [false, true]) {
      for (const n of [10, 12, 14, 16]) {
        const ms = timed(() => sanitizeEmailBodyForIframe(`<div style='${style(n)}'>x</div>`, blocked));
        expect(ms, `${n} escapes, blocked ${blocked}`).toBeLessThan(400);
      }
      expectLinear(`escapes, blocked ${blocked}`, (n) => sanitizeEmailBodyForIframe(`<div style='${style(n)}'>x</div>`, blocked), 5_000);
    }
  }, 120_000);
});

describe('reading url() and @import in a style or a sheet', () => {
  // Shapes that make a reader rescan: unclosed functions, strings and
  // comments repeated, imports left open inside brackets, many `;`.
  const SHAPES: Record<string, (n: number) => string> = {
    openImportsThenSemicolons: (n) => `${'@import "a"('.repeat(n / 12)}${';'.repeat(n)}`,
    openUrlImports: (n) => '@import url('.repeat(n / 12),
    openQuotedUrls: (n) => 'url("'.repeat(n / 5),
    spacesInUrl: (n) => `url(${' '.repeat(n)}x`,
    commentOpeners: (n) => '/*'.repeat(n / 2),
    quotes: (n) => '"\''.repeat(n / 2),
    backslashes: (n) => '\\'.repeat(n),
    brackets: (n) => `${'('.repeat(n / 2)}${')'.repeat(n / 2)}`,
    commentInUrl: (n) => 'url(/*'.repeat(n / 6),
    hashUrl: (n) => '#url(x/*'.repeat(n / 8),
    importComments: (n) => '@import/**/'.repeat(n / 11),
    badStrings: (n) => 'url("a\n'.repeat(n / 7),
    openImageSets: (n) => 'image-set("a'.repeat(n / 12),
    // A url() function with a string is read on inside: nested open ones.
    nestedUrlFunctions: (n) => 'url("a" '.repeat(n / 8),
    nestedUrlTokens: (n) => 'url("a" url(b"'.repeat(n / 14),
    cdoUrls: (n) => '<!--url(a"'.repeat(n / 10),
    // Imports in another at-rule's prelude, and bad strings of both quotes.
    importPreludes: (n) => `${'@import '.repeat(n / 8)}"a";`,
    alternatingBadStrings: (n) => 'url("\nurl(\'\n'.repeat(n / 14),
    imageSetStrings: (n) => `image-set(${'"a" 1x, '.repeat(n / 8)}`,
  };
  const READERS: Record<string, (css: string) => unknown> = {
    cssReferences: (css) => cssReferences(css),
    stripExternalStyleSheetCss: (css) => stripExternalStyleSheetCss(css),
    stripExternalCssUrls: (css) => stripExternalCssUrls(css),
    blocked: (css) => sanitizeEmailBodyForIframe(`<style>${css}</style>`, true),
    allowed: (css) => sanitizeEmailBodyForIframe(`<style>${css}</style>`, false),
    proxied: (css) => sanitizeEmailBodyForIframe(`<style>${css}</style>`, false, 'https://mail.example/api/remote-content/'),
    print: (css) => withoutAppOriginResources(`<style>${css}</style>`, 'https://mail.example'),
  };

  for (const [shape, make] of Object.entries(SHAPES)) {
    it(`${shape} stays linear`, () => {
      for (const [reader, read] of Object.entries(READERS)) {
        // A pattern that backtracks exponentially fails already here.
        const started = performance.now();
        read(make(24));
        expect(performance.now() - started, `${shape}, ${reader} at n = 24`).toBeLessThan(1000);
        // The readers on plain text are fast: at 2,000 characters even a
        // quadratic one stays under the floor, so they run at 20,000.
        const small = reader === 'cssReferences' || reader.startsWith('strip') ? 20_000 : 2_000;
        expectLinear(`${shape}, ${reader}`, (n) => read(make(n)), small);
      }
    }, 120_000);
  }
});

describe('headers and bodies read when a message is opened', () => {
  it('tells an empty HTML body from one with text', () => {
    for (const [label, html] of [
      ['style blocks that never close', (n: number) => '<style>'.repeat(n / 7)],
      ['style tags that never end', (n: number) => '<style '.repeat(n / 7)],
      ['tags that never end', (n: number) => '<'.repeat(n)],
      ['empty brackets', (n: number) => '<>'.repeat(n / 2)],
      ['closed style blocks', (n: number) => '<style></style>'.repeat(n / 15)],
    ] as const) {
      expectLinear(label, (n) => isHtmlBodyEffectivelyEmpty(html(n)), 30_000);
    }
  }, 120_000);

  it('reads the addresses a message was delivered to', () => {
    for (const [label, value] of [
      ['a run without an at sign', (n: number) => 'a'.repeat(n)],
      ['the same in brackets', (n: number) => `<${'a'.repeat(n)}`],
      ['open brackets', (n: number) => '<'.repeat(n)],
      ['at signs', (n: number) => '@'.repeat(n)],
    ] as const) {
      expectLinear(label, (n) => deliveryAddresses({ 'Delivered-To': value(n) }), 10_000);
    }
  }, 120_000);

  it('reads the unsubscribe links', () => {
    expectLinear('open brackets', (n) => parseUnsubscribeUrls('<'.repeat(n)), 30_000);
    expectLinear('open links', (n) => parseUnsubscribeUrls('<https://a.example/'.repeat(n / 19)), 30_000);
  }, 120_000);

  it('reads the marking of a label', () => {
    expectLinear('a name without a value', (n) => parseSioLabelMarking('a'.repeat(n)), 10_000);
    expectLinear('blanks behind a name', (n) => parseSioLabelMarking(`marking${spaces(n)}x`), 10_000);
    expectLinear('open quotes', (n) => parseSioLabelMarking('a="'.repeat(n / 3)), 10_000);
  }, 120_000);
});
