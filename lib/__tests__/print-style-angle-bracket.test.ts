/**
 * A plugin's print style goes into the Print window as part of an HTML string
 * (components/email/message-print-window.ts: `<style data-print-theme-css>`),
 * so what sanitizePrintThemeCss returns must hold no `<`: the HTML reader ends
 * the style element at `</style` whatever stands in front of it.
 *
 * A `<` is taken out of the text before anything reads it. One that only
 * comes into being when escapes are resolved (`\<3c ` is `\3c ` without its
 * `<`, which is the character again) is still there in the text that would
 * be returned, and such a sheet is refused whole.
 */
import { describe, expect, it } from 'vitest';
import { sanitizePrintThemeCss } from '../print/print-theme';
import { DISALLOWED_CSS_PATTERNS } from '../plugin-types';

const BS = '\\';
// `\<` followed by `3c ` reads as the name `<3c`; with the `<` taken out it is the escape `\3c `.
const LT = `${BS}<3c `;

describe('a print style comes back without any "<"', () => {
  it.each([
    ['in a selector', `.a${LT}/style>${LT}p>x{color:red}`],
    ['in a selector, as an element', `.a${LT}/style>${LT}img src=x>{color:red}`],
    ['in a value', `.a{font-family:x${LT}/style>${LT}b>}`],
    ['in a property name', `.a{x${LT}/style>:1}`],
    ['inside @media', `@media print{.a${LT}/style>{color:red}}`],
    ['in the condition of @media', `@media x${LT}/style>{.a{color:red}}`],
    ['in the condition of @supports', `@supports (x:y${LT}/style>){.a{color:red}}`],
  ])('%s', (_name, css) => {
    const out = sanitizePrintThemeCss(css).css;
    // Only the character itself counts: `\3c /style>` is harmless in an HTML string, `\</style>` ends the element.
    expect(out).not.toContain('<');
  });

  it('control: a "<" written plainly or as one escape is removed, as before', () => {
    for (const css of ['.a</style>{color:red}', `.a${BS}3c /style>{color:red}`, `.a${BS}</style>{color:red}`, '.a{content:"</style>"}', `.a{content:"${BS}3c /style>"}`]) {
      expect(sanitizePrintThemeCss(css).css).not.toContain('<');
    }
  });

  it('control: an honest print style keeps its rules', () => {
    const out = sanitizePrintThemeCss('h1{font-size:14pt}.pr-letterhead-header>p{margin:0}@media print{a[href^="http"]::after{content:" (" attr(href) ")"}}').css;
    expect(out).toContain('[data-print-theme] h1 {font-size:14pt}');
    expect(out).toContain('[data-print-theme] .pr-letterhead-header>p {margin:0}');
    expect(out).toContain('attr(href)');
  });

  it.each([
    ['the escape in upper case', `.a${BS}<3C /style>{color:red}`],
    ['the escape with six digits', `.a${BS}<00003c/style>{color:red}`],
    ['the escape ended by a line break', `.a${BS}<3c\n/style>{color:red}`],
    ['two "<" in front of the escape', `.a${BS}<<3c /style>{color:red}`],
    ['a "<" between the digits', `.a${BS}3<c /style>{color:red}`],
    ['in a string', `.a{content:"${BS}<3c /style>"}`],
    ['in a string, after a plain one', `.a{content:"<${BS}<3c /style>"}`],
    ['in a custom property', `.a{--x:${BS}<3c /style>}`],
    ['in an attribute selector', `a[title=${BS}<3c x]{color:red}`],
    ['behind a rule that is removed', `html ~ *{color:red}.a${BS}<3c /style>{color:blue}`],
  ])('nor with %s', (_name, css) => {
    expect(sanitizePrintThemeCss(css).css).not.toContain('<');
  });

  it('a sheet that would still hold one is refused whole, and says why', () => {
    const out = sanitizePrintThemeCss(`h1{color:red}.a${BS}<3c /style>{color:blue}`);
    expect(out.css).toBe('');
    expect(out.warnings).toEqual(['removed "<" characters', 'removed the stylesheet: it holds a "<" written as an escape']);
    // Written as an escape with no "<" near it: the same.
    expect(sanitizePrintThemeCss(`h1{color:red}.a::after{content:"${BS}3c "}`)).toMatchObject({ css: '', pageMargin: null });
  });

  it('a plain "<" costs only itself: the rules around it stay', () => {
    const out = sanitizePrintThemeCss('h1{color:red}.a::after{content:"a < b"}@page{margin:20mm}');
    expect(out).toEqual({
      css: '[data-print-theme] h1 {color:red}\n[data-print-theme] .a::after {content:"a  b"}',
      pageMargin: '20mm',
      warnings: ['removed "<" characters'],
    });
  });
});

// A plugin's print style loses its `<` characters, and it is checked for
// addresses (url(), image-set(), image(), src()). Taking a `<` out can turn
// what follows it into an escape: `\<75 rl(` is `\75 rl(` without its `<`,
// which every browser reads as `url(`. So the `<` goes first and the check
// runs on what is left, and on the text that is returned.
//
// What the sanitiser returns is read here with its escapes resolved, and
// that reading must spell none of the removed constructs.
const HOST = 'https://attacker.invalid/a';

/** CSS escapes resolved, the way a browser reads names (enough for these sheets). */
function decoded(css: string): string {
  return css.replace(/\\([0-9a-fA-F]{1,6})[ \t\n\r\f]?|\\([^\n\r\f0-9a-fA-F])/g, (_m, hex: string | undefined, ch: string | undefined) =>
    (hex ? String.fromCodePoint(parseInt(hex, 16)) : ch!));
}
function spelled(css: string): string[] {
  const text = decoded(css);
  return DISALLOWED_CSS_PATTERNS.filter((pattern) => new RegExp(pattern.source, 'i').test(text)).map((pattern) => pattern.source);
}

describe('a print style names no address after its "<" characters were taken out', () => {
  it.each([
    ['url()', `.a{background:${BS}<75 rl(${HOST})}`],
    ['url() with a quoted address', `.a{background:${BS}<75 rl("${HOST}")}`],
    ['url(), the escape further in', `.a{background:u${BS}<72 l(${HOST})}`],
    ['image-set()', `.a{background:${BS}<69 mage-set("${HOST}" 1x)}`],
    ['image()', `.a{background:${BS}<69 mage("${HOST}")}`],
    ['url() inside @media', `@media print{.a{background:${BS}<75 rl(${HOST})}}`],
  ])('%s', (_name, css) => {
    const out = sanitizePrintThemeCss(css).css;
    expect({ out, spelled: spelled(out) }).toEqual({ out, spelled: [] });
  });

  it('control: the plain and the escaped spelling are removed', () => {
    for (const css of [`.a{background:url(${HOST})}`, `.a{background:${BS}75 rl(${HOST})}`, `.a{background:url(${HOST})} .b{background:${BS}75rl(${HOST})}`]) {
      expect(spelled(sanitizePrintThemeCss(css).css)).toEqual([]);
    }
  });

  it('control: a fragment url and an honest "<" in generated text', () => {
    expect(sanitizePrintThemeCss('.a{filter:url(#blur)}').css).toContain('url(#blur)');
    expect(sanitizePrintThemeCss('.a::before{content:"a < b"}').css).toBe('[data-print-theme] .a::before {content:"a  b"}');
  });

  it.each([
    ['url() in upper case', `.a{background:${BS}<55 RL(${HOST})}`],
    ['url(), two "<" in front of the escape', `.a{background:${BS}<<75 rl(${HOST})}`],
    ['url(), the "<" between the digits', `.a{background:${BS}7<5 rl(${HOST})}`],
    ['url(), every letter behind a "<"', `.a{background:${BS}<75 ${BS}<72 ${BS}<6c (${HOST})}`],
    ['url() next to a plain one', `.z{background:url(x)}.a{background:${BS}<75 rl(${HOST})}`],
    ['-webkit-image-set()', `.a{background:-webkit-${BS}<69 mage-set("${HOST}" 1x)}`],
    ['src()', `.a{background:${BS}<73 rc("${HOST}")}`],
    ['@import', `@${BS}<69 mport "${HOST}";.a{color:red}`],
    ['@import inside @media', `@media print{@${BS}<69 mport "${HOST}";.a{color:red}}`],
    ['url() in the condition of @supports', `@supports (background:${BS}<75 rl(${HOST})){.a{color:red}}`],
    ['expression()', `.a{width:${BS}<65 xpression(alert(1))}`],
    ['a "<" inside the name and no escape', `.a{background:ur<l(${HOST})}`],
    ['a "<" between the name and the bracket', `.a{background:url<(${HOST})}`],
  ])('more spellings: %s', (_name, css) => {
    const out = sanitizePrintThemeCss(css).css;
    expect({ out, spelled: spelled(out) }).toEqual({ out, spelled: [] });
    expect(out).not.toContain('attacker.invalid');
  });

  it('a backslash that is itself escaped hides nothing and is left alone', () => {
    // `\\<75 rl(` is a backslash, then `75`, then the function `rl(`: no url() with or without the "<".
    const out = sanitizePrintThemeCss(`.a{font-family:x${BS}${BS}<75 rl(a)}`).css;
    expect(out).toBe(`[data-print-theme] .a {font-family:x${BS}${BS}75 rl(a)}`);
  });
});
