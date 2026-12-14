/**
 * What a mail's CSS loads after the sanitizer, judged by a CSS parser that is
 * not ours (lightningcss, Firefox's CSS crate). Every shape runs with an
 * address on the app's own origin and with a remote one, as a style attribute
 * and as a sheet, in blocked, allowed and proxied mode, and through the
 * print copy. It fails when anything loads from the app's origin (outside
 * the proxy's folder), or anything remote in blocked or proxied mode.
 */
import { describe, expect, it } from 'vitest';
import { transform, transformStyleAttribute } from 'lightningcss';
import { sanitizeEmailBodyForIframe } from '../email-sanitization';
import { withoutAppOriginResources } from '../email-external-resources';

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
];

/** @import forms; `X` stands for the sheet's address. */
const IMPORTS = [
  '@import "X";', "@import 'X';", '@import url(X);', '@import url("X");', '@import"X";', '@import/**/"X";',
  '@import /**/"X";', '@import "X', "@import 'X", '@IMPORT "X";', `@${B}69mport "X";`, `@import "${B}\nX";`,
  `@import "${B}9 X";`, '@import "X" screen;', '@import url(X) layer(a);', '@import "X";@import "X";',
  '@import "a" ; @import "X";',
];

const attr = (style: string) => style.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const dependencies = (deps: Array<{ type: string; url?: string }> | undefined) => (deps ?? []).map((d) => d.url ?? '');
const loadsOfStyle = (style: string) => dependencies(transformStyleAttribute({ code: Buffer.from(style), analyzeDependencies: true, errorRecovery: true }).dependencies as never);
const loadsOfSheet = (css: string) => dependencies(transform({ filename: 'mail.css', code: Buffer.from(css), analyzeDependencies: true, errorRecovery: true }).dependencies as never);

/** What is wrong with one load: '' when nothing. */
function verdict(url: string, mode: 'blocked' | 'allowed' | 'proxied' | 'print'): string {
  if (!url || url.startsWith('#')) return '';
  let resolved: URL;
  try {
    resolved = new URL(url, BASE);
  } catch {
    return '';
  }
  if (resolved.origin === ORIGIN) return mode === 'proxied' && resolved.href.startsWith(PROXY) ? '' : `app origin: ${resolved.href}`;
  if (!/^https?:$/.test(resolved.protocol)) return '';
  return mode === 'blocked' || mode === 'proxied' ? `remote in ${mode}: ${resolved.href}` : '';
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
    const printed = parse(withoutAppOriginResources(html, ORIGIN));
    for (const url of loads(printed)) {
      const problem = verdict(url, 'print');
      if (problem) found.push(`${context}, print: ${problem}  <=  ${css}`);
    }
  }
  return found;
}

describe('what a mail\'s CSS loads after the sanitizer, read by lightningcss', () => {
  const both = (shape: string, own: string, ext: string) => [shape.replace(/X/g, own), shape.replace(/X/g, ext)];

  it('url() shapes in a style and in a sheet', () => {
    const found = URL_SHAPES.flatMap((shape) => both(shape, OWN, EXT).flatMap((url) => [
      ...problems(`background:${url}`, true),
      ...problems(`.a{background:${url}}`, false),
    ]));
    expect(found).toEqual([]);
  });

  it('declaration lists where a url( elsewhere could hide the real one', () => {
    const found = DECLARATIONS.flatMap((d) => both(d, OWN, EXT).flatMap((css) => [...problems(css, true), ...problems(`.a{${css}}`, false)]));
    expect(found).toEqual([]);
  });

  it('sheets', () => {
    expect(SHEETS.flatMap((s) => both(s, OWN, EXT).flatMap((css) => problems(css, false)))).toEqual([]);
  });

  it('@import forms', () => {
    const found = IMPORTS.flatMap((s) => [
      ...both(s, '/api/x.css', 'https://t.example/x.css'),
      s.replace(/X/g, '/api/a"b.css').replace(/^@import "/, "@import '").replace(/";/, "';"),
    ]).flatMap((css) => problems(`${css} .a{color:red}`, false));
    expect(found).toEqual([]);
  });
});
