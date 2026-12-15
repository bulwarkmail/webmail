/**
 * What a mail's CSS loads after the sanitizer, judged by a CSS parser that is
 * not ours (lightningcss, Firefox's CSS crate). Every shape runs with an
 * address on the app's own origin and with a remote one, as a style attribute
 * and as a sheet, in blocked, allowed and proxied mode, and through what
 * the app's own page shows: the print copy, the template preview and the
 * parked reply quote. It fails when anything loads from the app's origin
 * (outside the proxy's folder), anything remote in blocked or proxied mode,
 * or anything remote in a preview or a parked quote.
 */
import { describe, expect, it } from 'vitest';
import { loadsOfSheet, loadsOfStyle } from './helpers/css-loads';
import { sanitizeEmailBodyForIframe, sanitizeEmailHtml, sanitizeEmailHtmlForPreview } from '../email-sanitization';
import { parkRemoteResources, withoutAppOriginResources } from '../email-external-resources';

const ORIGIN = window.location.origin;
const BASE = `${ORIGIN}/mail/inbox/`;
const PROXY = `${ORIGIN}/api/remote-content/`;
const OWN = '/../../../api/x';
const EXT = 'https://t.example/x';
const B = '\\';

/** url() shapes; `X` stands for the address. */
const URL_SHAPES = [
  'url(X)', 'url("X")', "url('X')", 'URL(X)', 'UrL("X")', 'url( X )', 'url(\tX)', 'url(\nX)',
  'url(")X")', "url(')X')", 'url(" )X")', `url("${B}")X")`, `url("${B}22 )X")`, `url('${B}')X')`,
  'url("X', 'url(X', "url('X", 'url("X\')', 'url(\'X")', `url("X${B}`, `url(X${B}`,
  'url(\u00a0X)', 'url(\ufeffX)', 'url(\u2003X)', `url(${B}a0 X)`, `url(${B}feff X)`,
  // A hex escape takes one CSS white space after it, never a no-break space.
  `url(${B}68\u00a0X)`, `url(${B}68\ufeffX)`,
  `url(X${B}20 )`, `url(${B}20 X)`, `url(${B}9 X)`,
  'url(url(X))', 'url(url("X"))', 'url("url(X)")', 'url("a" "X")', 'url(/**/"X")', 'url("X"/**/)',
  `url("${B}\nX")`, 'url("\nX")', 'url(cid:)X)', 'url(#)X)',
  'image-set("X" 1x)', 'image-set(url(X) 1x)', '-webkit-image-set("X" 1x)', 'image-set("X"', 'image-set(url(")X") 1x)',
  `${B}75rl(X)`, `${B}75 rl("X")`, `u${B}72l(X)`,
];

/** Whole declaration lists where a `url(` elsewhere could hide the real one. */
const DECLARATIONS = [
  'color:red;/* url(cid:x */ background:url(X); /* ) */',
  'content:"url(cid:x"; background:url(X); --y:")"',
  "--a:'url(data:x'; background:url(X); --b:')'",
  'a:#url(cid:b/*);"*/);background:url(X);"',
  'a:1url(cid:b/*);"*/);background:url(X);"',
  'color:red;background:url(cid:a) , url(X)',
  // Inside a url() function the browser reads an unquoted url( as a url
  // token, where a quote or `/*` is part of the address.
  'background:url("cid:x" url(b")); background:url(X); --z:"',
  "background:url('cid:x' url(b')); background:url(X); --z:'",
  'background:url( "cid:x" url(b")); background:url(X); --z:"',
  '--a:url("cid:x" url(b")); background:url(X); --z:"',
  'background:url("cid:x" url(/*)); background:url(X); --z:"*/"',
  'background:url("cid:x" <!--url(a"b)); background:url(X); --z:"',
  // `<!--` is a token of its own: the url( after it is a url token.
  '--a:<!--url(a"b); background:url(X); --c:"',
  '--a:<!--url(/*); background:url(X); --c:"*/"',
  // A form feed ends a string as a line break does.
  `--a:"\f url(cid:x"; background:url(X); --z:")"`,
  // Strings of image functions, past comments, strings and url tokens.
  "background:image-set(url(a'cid:x) 1x); background:image-set(\"X\" 1x); --q:'",
  "background:-webkit-image-set(url(a'cid:x) 1x); background:-webkit-image-set(\"X\" 1x); --q:'",
  "/* image-set('cid:x */ background:image-set(\"X\" 1x); --q:'",
  "content:\"image-set('cid:x\"; background:image-set(\"X\" 1x); --q:'",
  'background:image("X")', 'background:cross-fade("X", "X")', 'background:src("X")', 'background:image-set(type("image/png") "X" 1x)',
  // Found by css-load-fuzz.test.ts. A url token inside a url() function:
  // lightningcss reports it here; the browser drops the function (CSS
  // Values 4, a url() takes one string), so the stricter reading is kept.
  "cid:x-->URL(''@import .a{background:url(X)}",
  // An address of white space alone resolves to the page itself.
  `background:url(${B} )`, 'background:url(" ")', `background:url(${B}20)`,
];

/** Sheets. */
const SHEETS = [
  '.a{background:url(X)}',
  '/* url(cid:x */ .a{background:url(X)} /* ) */',
  '[title="url(cid:x"] {color:red} .a{background:url(X)} [title=")"]{color:red}',
  '@font-face{font-family:f;src:url(X)}',
  '.a{background:image-set("X" 1x)}',
  '@media screen{.a{background:url(X)}}',
  '.a{content:"url(";background:url(X)}',
  '.z{background:url("cid:x" url(b"));} .a{background:url(X)} .y{content:"}',
  '@import url("cid:x" url(b")); .a{background:url(X)} .y{content:"}',
  // A statement taken out must not join `/` and `*` into a comment opener.
  '.z{} /@import "https://t.example/y.css";* "*/ .a{background:url(X)} "',
  '.z{} /@import "/api/y.css";* "*/ .a{background:url(X)} "',
  // Found by css-load-fuzz.test.ts: an @import in another at-rule's prelude
  // names nothing, and taking it out must not give that at-rule an address.
  `@${B}69mport ;@import @import "https://t.example/y.css";"}`,
  '@import @import "https://t.example/y.css"; "X";',
  `@${B}69mport @${B}69mport URL(background:image-set("X" 1x);"-webkit-image-set(`,
  // A `<` the output writer escaped ran on into the escape after it.
  `.q{background:url(/../../../api/q)} .z{x:<${B}75rl(https://t.example/a"b)} .x{content:")} .a{background:url(X)} .y{content:"}`,
  `.q{background:url(/../../../api/q)} .z{x:<${B}75rl(a"b)} .x{content:")} .a{background:url(X)} .y{content:"}`,
  // An at-rule with a block ends at the block.
  '@import "/api/y.css" {color:red} .a{background:url(X)}',
];

/** @import forms; `X` stands for the sheet's address. */
const IMPORTS = [
  '@import "X";', "@import 'X';", '@import url(X);', '@import url("X");', '@import"X";', '@import/**/"X";',
  '@import /**/"X";', '@import "X', "@import 'X", '@IMPORT "X";', `@${B}69mport "X";`, `@import "${B}\nX";`,
  `@import "${B}9 X";`, '@import "X" screen;', '@import url(X) layer(a);', '@import "X";@import "X";',
  '@import "a" ; @import "X";',
];

const attr = (style: string) => style.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/** What is wrong with one load: '' when nothing. */
function verdict(url: string, mode: 'blocked' | 'allowed' | 'proxied' | 'print' | 'preview' | 'parked' | 'parked, proxied'): string {
  if (!url || url.startsWith('#')) return '';
  let resolved: URL;
  try {
    resolved = new URL(url, BASE);
  } catch {
    return '';
  }
  const proxied = mode === 'proxied' || mode === 'parked, proxied';
  if (resolved.origin === ORIGIN) return proxied && resolved.href.startsWith(PROXY) ? '' : `app origin: ${resolved.href}`;
  if (!/^https?:$/.test(resolved.protocol)) return '';
  return mode === 'allowed' || mode === 'print' ? '' : `remote in ${mode}: ${resolved.href}`;
}

function parse(html: string): HTMLElement {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div;
}

const MODES = [['blocked', true, null], ['allowed', false, null], ['proxied', false, PROXY]] as const;

/** Every wrong load of `css` as a style attribute (when `asAttribute`) and as a sheet. */
function problems(css: string, asAttribute: boolean): string[] {
  const found: string[] = [];
  const contexts: Array<[string, string, (out: HTMLElement) => string[]]> = [];
  if (asAttribute) {
    contexts.push(['attribute', `<p style="${attr(css)}">x</p>`, (out) => loadsOfStyle(out.querySelector('p')?.getAttribute('style') ?? '')]);
  }
  contexts.push(['sheet', `<style>${css}</style><p class="a">x</p>`, (out) => loadsOfSheet(out.querySelector('style')?.textContent ?? '')]);
  for (const [context, html, loads] of contexts) {
    for (const [mode, block, proxy] of MODES) {
      const out = parse(sanitizeEmailBodyForIframe(html, block, proxy).html);
      for (const url of loads(out)) {
        const problem = verdict(url, mode);
        if (problem) found.push(`${context}, ${mode}: ${problem}  <=  ${css}`);
      }
    }
    // What the app's own page shows, where no CSP stands behind the sanitizer.
    const quote = withoutAppOriginResources(sanitizeEmailHtml(html), ORIGIN);
    const pages = [
      ['print', quote],
      // The app-origin pass on HTML that skipped DOMPurify: stricter than any page.
      ['print', withoutAppOriginResources(html, ORIGIN)],
      ['preview', sanitizeEmailHtmlForPreview(html)],
      ['parked', parkRemoteResources(quote).html],
      ['parked, proxied', parkRemoteResources(quote, PROXY).html],
    ] as const;
    for (const [mode, page] of pages) {
      for (const url of loads(parse(page))) {
        const problem = verdict(url, mode);
        if (problem) found.push(`${context}, ${mode}: ${problem}  <=  ${css}`);
      }
    }
  }
  return found;
}

describe('what a mail\'s CSS loads after the sanitizer, read by lightningcss', () => {
  const both = (shape: string, own: string, ext: string) => [shape.replace(/X/g, own), shape.replace(/X/g, ext)];

  // In groups of ten shapes, each with a timeout of its own: one shape
  // takes about 0.2 s on a fast machine, and CI runners are slower.
  const groups = <T,>(items: T[]) => Array.from({ length: Math.ceil(items.length / 10) }, (_, k) => items.slice(k * 10, k * 10 + 10));

  groups(URL_SHAPES).forEach((shapes, k) => {
    it(`url() shapes in a style and in a sheet, group ${k + 1}`, () => {
      const found = shapes.flatMap((shape) => both(shape, OWN, EXT).flatMap((url) => [
        ...problems(`background:${url}`, true),
        ...problems(`.a{background:${url}}`, false),
      ]));
      expect(found).toEqual([]);
    }, 60_000);
  });

  groups(DECLARATIONS).forEach((declarations, k) => {
    it(`declaration lists where a url( elsewhere could hide the real one, group ${k + 1}`, () => {
      const found = declarations.flatMap((d) => both(d, OWN, EXT).flatMap((css) => [...problems(css, true), ...problems(`.a{${css}}`, false)]));
      expect(found).toEqual([]);
    }, 60_000);
  });

  it('sheets', () => {
    expect(SHEETS.flatMap((s) => both(s, OWN, EXT).flatMap((css) => problems(css, false)))).toEqual([]);
  }, 60_000);

  it('@import forms', () => {
    const found = IMPORTS.flatMap((s) => [
      ...both(s, '/api/x.css', 'https://t.example/x.css'),
      s.replace(/X/g, '/api/a"b.css').replace(/^@import "/, "@import '").replace(/";/, "';"),
    ]).flatMap((css) => problems(`${css} .a{color:red}`, false));
    expect(found).toEqual([]);
  }, 60_000);
});
