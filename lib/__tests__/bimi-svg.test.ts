// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { validateMarkCertificate, splitPem } from '@/lib/bimi/certificate';
import { drawDeadline } from '@/lib/bimi/draw';
import { bimiRoots } from '@/lib/bimi/roots';
import { checkedStyle } from '@/lib/bimi/style';
import { checkedSvg, checkSvg, INDICATOR_SIZE, MAX_SELF_ASSERTED_BYTES, rasterize } from '@/lib/bimi/svg';

const svg = (body: string, root = 'version="1.2" baseProfile="tiny-ps" viewBox="0 0 100 100"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${root}><title>Brand</title>${body}</svg>`;
const strict = { strictProfile: true };
const lenient = { strictProfile: false };

describe('checkSvg', () => {
  it('accepts a Tiny PS logo', () => {
    expect(checkSvg(svg('<rect width="100" height="100" fill="#0a6"/>'), strict)).toBeNull();
  });

  it('refuses scripts, event handlers and foreign content', () => {
    expect(checkSvg(svg('<script>alert(1)</script>'), lenient)).toMatch(/script/);
    expect(checkSvg(svg('<rect width="1" height="1" onclick="alert(1)"/>'), lenient)).toBe('event handler');
    expect(checkSvg(svg('<foreignObject><div/></foreignObject>'), lenient)).toMatch(/foreignobject/);
    expect(checkSvg(svg('<animate attributeName="x"/>'), lenient)).toMatch(/animate/);
  });

  it('refuses anything loaded from elsewhere', () => {
    expect(checkSvg(svg('<use xlink:href="https://tracker.example/a.svg#x"/>'), lenient)).toBe('external reference');
    expect(checkSvg(svg('<rect fill="url(https://tracker.example/p)"/>'), lenient)).toBe('external reference');
    expect(checkSvg(svg('<style>@import "https://tracker.example/s.css";</style>'), lenient)).toBe('external reference');
    // References inside the document are fine.
    expect(checkSvg(svg('<defs><linearGradient id="g"/></defs><rect fill="url(#g)"/><use xlink:href="#g"/>'), lenient)).toBeNull();
  });

  it('refuses entity declarations', () => {
    expect(checkSvg(`<!DOCTYPE svg [<!ENTITY a "aaaa">]>${svg('<rect/>')}`, lenient)).toBe('doctype');
  });

  it('refuses a logo that isn\'t square', () => {
    expect(checkSvg(svg('<rect/>', 'version="1.2" baseProfile="tiny-ps" viewBox="0 0 200 100"'), lenient)).toBe('not square');
  });

  it('holds self-published logos to the profile, certificate logos only to safety', () => {
    const plain = svg('<rect/>', 'viewBox="0 0 100 100"');
    expect(checkSvg(plain, strict)).toBe('not tiny-ps');
    expect(checkSvg(plain, lenient)).toBeNull();
    const big = svg(`<desc>${'x'.repeat(40 * 1024)}</desc>`);
    expect(checkSvg(big, strict)).toBe('too large');
    expect(checkSvg(big, lenient)).toBeNull();
  });
});

describe('rasterize', () => {
  it('draws a square PNG of the indicator size', async () => {
    const png = await rasterize(svg('<rect width="100" height="100" fill="#0a6"/>'));
    const meta = await sharp(png).metadata();
    expect(meta.format).toBe('png');
    expect([meta.width, meta.height]).toEqual([INDICATOR_SIZE, INDICATOR_SIZE]);
    const { data } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
    // The fill colour, not an empty canvas.
    expect([data[0], data[1], data[2]]).toEqual([0x00, 0xaa, 0x66]);
  });
});

describe('a logo written with character references and escapes', () => {
  /**
   * The logo check reads attribute values as they are written. An XML parser reads them after
   * decoding character references (&#97; is "a"), and a CSS parser after dropping comments and
   * decoding escapes. So the check has to judge the value the drawing library will see:
   *  1. a <use> may not point at something that holds a <use>, however the id or the reference is
   *     spelled;
   *  2. a style attribute may not ask for a filter, however the property name is spelled.
   *
   * The drawing cases show what the library makes of each spelling, so a logo that the check accepts
   * is known to be drawn the way the check thinks it refused.
   */

  const HEAD = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.2" baseProfile="tiny-ps" viewBox="0 0 100 100"><title>Brand</title>';
  const TAIL = '</svg>';
  const refused = (svg: string) => checkSvg(svg, { strictProfile: true }) !== null;

  /** Alpha of the pixel at x, y of the logo drawn at 100 x 100. */
  async function alphaAt(svg: string, x: number, y: number): Promise<number> {
    const raw = await sharp(Buffer.from(svg)).resize(100, 100).ensureAlpha().raw().toBuffer();
    return raw[(y * 100 + x) * 4 + 3];
  }

  /** A group of two <use> (id `id`), used once more through `href`: the square at 50,50 exists only through both levels. */
  const twoLevels = (id: string, href: string) => `${HEAD}<defs><g id="a0"><rect width="10" height="10"/></g>`
    + `<g id="${id}"><use href="#a0"/><use href="#a0" x="50"/></g></defs><use href="${href}" y="50"/>${TAIL}`;

  /** `10 ** levels` uses of one square, each level's id written with a character reference. */
  function multiplied(levels: number): string {
    let defs = '<g id="&#97;0"><rect width="1" height="1"/></g>';
    for (let i = 1; i <= levels; i++) defs += `<g id="&#97;${i}">${`<use href="#a${i - 1}"/>`.repeat(10)}</g>`;
    return `${HEAD}<defs>${defs}</defs><use href="#a${levels}"/>${TAIL}`;
  }

  describe('a <use> of something that holds a <use>', () => {
    it.each([
      ['the id written with a character reference', twoLevels('&#97;1', '#a1')],
      ['the id written with a hexadecimal character reference', twoLevels('&#x61;1', '#a1')],
      ['the reference written with a character reference', twoLevels('a1', '#&#97;1')],
      ['both written with different references to the same character', twoLevels('a&amp;1', '#a&#38;1')],
    ])('is refused with %s', async (_name, svg) => {
      // The drawing library follows both levels: the inner square is painted.
      expect(await alphaAt(svg, 55, 55)).toBe(255);
      expect(refused(svg)).toBe(true);
    });

    it('is refused for a logo of 2 KB that multiplies one square a billion times', () => {
      const svg = multiplied(9);
      expect(Buffer.byteLength(svg)).toBeLessThan(2048);
      expect(refused(svg)).toBe(true);
    });
  });

  describe('a style attribute that asks for a filter', () => {
    const styled = (style: string) => `${HEAD}<rect x="40" y="40" width="20" height="20" style="${style}"/>${TAIL}`;

    // Control: the plain spelling is refused today, and without a filter nothing is painted outside the square.
    it('is refused when written plainly', async () => {
      expect(refused(styled('fill:#000;filter:blur(8px)'))).toBe(true);
      expect(await alphaAt(styled('fill:#000'), 33, 50)).toBe(0);
    });

    it.each([
      ['a character reference in the property name', 'fill:#000;&#102;ilter:blur(8px)'],
      ['a comment before the property name', 'fill:#000;/**/filter:blur(8px)'],
      ['a CSS escape in the property name', 'fill:#000;f\\69lter:blur(8px)'],
    ])('is refused with %s', async (_name, style) => {
      // The drawing library applies the filter: the blur paints outside the square.
      expect(await alphaAt(styled(style), 33, 50)).toBeGreaterThan(0);
      expect(refused(styled(style))).toBe(true);
    });

    it('is refused when an attribute is a character reference away from a filter or an outside address', () => {
      expect(refused(`${HEAD}<rect width="10" height="10" style="&#x66;&#x69;lter : blur(8px)"/>${TAIL}`)).toBe(true);
      expect(refused(`${HEAD}<rect width="10" height="10" fill="u&#114;l(https://pictures.example/p)"/>${TAIL}`)).toBe(true);
      expect(refused(`${HEAD}<use href="&#104;ttps://pictures.example/a.svg#x"/>${TAIL}`)).toBe(true);
    });
  });

  describe('what is drawn', () => {
    const honest = '<?xml version="1.0" encoding="utf-8"?>\n<!-- Made with a drawing tool -->\n'
      + '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.2" baseProfile="tiny-ps" viewBox="0 0 100 100">'
      + '<title>Brand &amp; Co</title><defs><circle id="&#100;ot" cx="5" cy="5" r="5" fill="#0a6"/></defs>'
      + '<rect width="40" height="40" style="fill:#06c"/><use xlink:href="#dot" x="60" y="60"/><![CDATA[ ]]></svg>';

    it('is the checked document: no comments, no instructions, references resolved', () => {
      const checked = checkedSvg(honest, { strictProfile: true });
      expect(checked.ok).toBe(true);
      if (!checked.ok) return;
      expect(checked.svg).not.toContain('<!--');
      expect(checked.svg).not.toContain('<?');
      expect(checked.svg).toContain('id="dot"');
      expect(checked.svg).toContain('<title>Brand &amp; Co</title>');
      // Checking what is drawn gives the same document again.
      expect(checkedSvg(checked.svg, { strictProfile: true })).toEqual(checked);
    });

    it('draws the same picture as the logo that came in', async () => {
      const checked = checkedSvg(honest, { strictProfile: true });
      if (!checked.ok) throw new Error(checked.reason);
      const pixels = (svg: string) => sharp(Buffer.from(svg)).resize(100, 100).ensureAlpha().raw().toBuffer();
      expect((await pixels(checked.svg)).equals(await pixels(honest))).toBe(true);
    });

    it('accepts a logo that starts with a byte order mark', () => {
      const bom = String.fromCharCode(0xfeff);
      expect(checkSvg(`${bom}${HEAD}<rect width="100" height="100"/>${TAIL}`, { strictProfile: true })).toBeNull();
    });

    it('refuses what an XML parser would not read: stray characters, unknown entities, references to nothing', () => {
      for (const body of [
        `<rect width="1" height="1"/>${String.fromCharCode(1)}`,
        '<rect id="&nbsp;" width="1" height="1"/>',
        '<rect id="&#0;" width="1" height="1"/>',
        '<rect id="a &amp b" width="1" height="1"/>',
      ]) expect(refused(`${HEAD}${body}${TAIL}`)).toBe(true);
    });
  });
});

describe('a style attribute read as a CSS parser reads it', () => {
  /**
   * The check reads a style attribute the way a CSS parser does before it looks for properties the
   * profile doesn't have. A CSS parser sees a comment only where one can start: "/*" inside a quoted
   * string, inside url(...) or after a backslash is ordinary text to it, and the declarations after
   * it still apply. So the check must not skip them either: a logo whose style asks for a filter is
   * refused, or what is handed to the drawing no longer carries the filter.
   *
   * A style attribute may set a short list of properties to plain values. What is drawn is those
   * declarations written out again, not the text that came in.
   */

  const HEAD = '<svg xmlns="http://www.w3.org/2000/svg" version="1.2" baseProfile="tiny-ps" viewBox="0 0 100 100"><title>Brand</title>';
  const TAIL = '</svg>';
  /** A square in the middle; `style` is written into a double-quoted attribute. */
  const logo = (style: string) => `${HEAD}<rect x="30" y="30" width="40" height="40" fill="#06c" style="${style}"/>${TAIL}`;
  const pixels = (svg: string) => sharp(Buffer.from(svg, 'utf8')).resize(100, 100).ensureAlpha().raw().toBuffer();
  const strict = { strictProfile: true };

  /**
   * Whether the logo is refused, or else drawn exactly like `plain` (the same logo with the filter
   * left out). Either is fine; a blurred square is not.
   */
  async function withoutEffect(style: string, plain: string): Promise<boolean> {
    const checked = checkedSvg(logo(style), strict);
    if (!checked.ok) return true;
    return (await pixels(checked.svg)).equals(await pixels(logo(plain)));
  }

  describe('a style attribute that asks for a filter behind something that only looks like a comment', () => {
    // Control: an honest style with a quoted font name is accepted.
    it('accepts a style with a quoted font name', () => {
      expect(checkedSvg(logo("font-family:'Helvetica Neue', Arial; stroke:#000"), strict).ok).toBe(true);
    });

    it.each([
      ['"/*" inside a quoted string, never closed', "font-family:'/*';filter:blur(9px)", "font-family:'/*'"],
      ['"/*" inside a quoted string, "*/" inside a later one', "font-family:'/*';filter:blur(9px);font-family:'*/'", "font-family:'/*';font-family:'*/'"],
      ['"/*" inside a string in the other quotes', 'font-family:&quot;/*&quot;;filter:blur(9px)', 'font-family:&quot;/*&quot;'],
      ['"/*" after a backslash', 'x\\/*;filter:blur(9px)', 'x\\/*'],
      ['"/*" inside url(...)', 'stroke:url(#/*);filter:blur(9px)', 'stroke:url(#/*)'],
      ['the same with drop-shadow', "font-family:'/*';filter:drop-shadow(0 0 9px #000)", "font-family:'/*'"],
      ['the same with spaces around the colon', "font-family:'/*'; filter : blur(9px)", "font-family:'/*'"],
      // A string that holds the other kind of quote, an escaped quote, or a line break behind a backslash.
      ['"/*" after a quote of the other kind inside the string', "font-family:'&quot;/*';filter:blur(9px)", "font-family:'&quot;/*'"],
      ['"/*" after an escaped quote inside the string', "font-family:'a\\'/*';filter:blur(9px)", "font-family:'a\\'/*'"],
      ['"/*" in a string after one that ends on an escaped backslash', "font-family:'a\\\\';filter:blur(9px);font-family:'/*'", "font-family:'a\\\\';font-family:'/*'"],
      ['"/*" in a string continued over a line break', "font-family:'/*\\&#10;';filter:blur(9px)", "font-family:'/*\\&#10;'"],
      ['the property name written with an escape behind the string', "font-family:'/*';f\\69lter:blur(9px)", "font-family:'/*'"],
      ['an at-rule in front', "@media all{};font-family:'/*';filter:blur(9px)", "font-family:'/*'"],
      ['an @import with the opener in its string', "@import '/*';filter:blur(9px)", ''],
      ['a comment that closes inside what looks like a string', "/* ' */filter:blur(9px)/* ' */", ''],
    ])('%s', async (_name, style, plain) => {
      expect(await withoutEffect(style, plain)).toBe(true);
    });

    it('takes the same text in another attribute as that attribute\'s value and nothing more', async () => {
      // A presentation attribute sets one property; a declaration behind it is not one.
      const attribute = (value: string) => `${HEAD}<rect x="30" y="30" width="40" height="40" fill="#06c" font-family="${value}"/>${TAIL}`;
      const checked = checkedSvg(attribute("'/*';filter:blur(9px)"), strict);
      if (checked.ok) expect((await pixels(checked.svg)).equals(await pixels(attribute("'/*'")))).toBe(true);
      // An address outside the document behind such a string is found all the same.
      expect(checkedSvg(`${HEAD}<rect width="40" height="40" fill="&#39;/*&#39; &#117;rl(https://pictures.example/p)"/>${TAIL}`, strict))
        .toEqual({ ok: false, reason: 'external reference' });
      expect(checkedSvg(`${HEAD}<rect width="40" height="40" stroke="&#39;/*&#39; u\\72l(https://pictures.example/p)"/>${TAIL}`, strict).ok).toBe(false);
    });

    it('refuses a style sheet, also as CDATA and with the same text inside', () => {
      for (const sheet of [
        "<style>rect{font-family:'/*';filter:blur(9px)}</style>",
        "<style><![CDATA[rect{font-family:'/*';filter:blur(9px)}]]></style>",
        '<style type="text/css">@media all{rect{filter:blur(9px)}}</style>',
        "<style>@font-face{font-family:'/*'}rect{filter:blur(9px)}</style>",
      ]) {
        const checked = checkedSvg(`${HEAD}${sheet}<rect x="30" y="30" width="40" height="40" fill="#06c"/>${TAIL}`, strict);
        expect(checked, sheet).toEqual({ ok: false, reason: 'forbidden element <style>' });
      }
    });
  });

  describe('what a style attribute may hold', () => {
    it.each([
      ['a string that never closes', "font-family:'Brand Sans"],
      ['a comment that never closes', 'fill:#06c /* blue'],
      ['a function that never closes', 'fill:rgb(0, 102, 204'],
      ['a line break inside a string', "font-family:'Brand&#10;Sans'"],
      ['a backslash at the end', 'fill:#06c\\'],
      ['an escape that names no character', 'fill:\\110000 red'],
      ['a block', 'fill:#06c;{stroke:#000}'],
      ['a bracket', 'fill:[red]'],
      ['an at-rule', '@media print{fill:#000}'],
      ['a declaration without a colon', 'fill #06c'],
      ['a declaration without a value', 'fill:;stroke:#000'],
    ])('refuses %s', (_name, style) => {
      expect(checkedSvg(logo(style), strict).ok).toBe(false);
    });

    it.each([
      ['a filter', 'filter:url(#f)'],
      ['a mask', 'mask:url(#m)'],
      ['a clip path', 'clip-path:url(#c)'],
      ['a marker', 'marker-end:url(#m)'],
      ['a blend mode', 'mix-blend-mode:multiply'],
      ['a custom property', '--brand:#06c'],
      ['a property with a vendor prefix', '-webkit-filter:blur(2px)'],
      ['url() in a listed property', 'fill:url(#g)'],
      ['var()', 'fill:var(--brand)'],
      ['calc()', 'stroke-width:calc(1px + 2px)'],
      ['a function inside a colour', 'fill:rgb(var(--r), 0, 0)'],
      ['!important', 'fill:#06c !important'],
      ['a colour function where no colour belongs', 'opacity:rgb(0, 0, 0)'],
      ['a string where no font name belongs', "fill:'#06c'"],
      ['a unit CSS does not have', 'stroke-width:2furlongs'],
      ['a division', 'font:12px/14px Arial'],
    ])('refuses %s', (_name, style) => {
      expect(checkedSvg(logo(style), strict).ok).toBe(false);
    });

    it('writes out the declarations it checked, not the text that came in', () => {
      const written = (style: string) => {
        const checked = checkedStyle(style);
        return checked.ok ? checked.style : checked.reason;
      };
      expect(written('fill:#06c')).toBe('fill:#06c');
      expect(written(' /* brand */ FILL : #06C ;; stroke:rgb( 0 , 0,0 ) ; ')).toBe('fill:#06C;stroke:rgb(0 , 0 , 0)');
      expect(written('f\\69ll-opacity:.5;str\\6f ke-width:1.5PX')).toBe('fill-opacity:.5;stroke-width:1.5px');
      expect(written("font-family:'Helvetica Neue',Arial;font-size:12pt")).toBe('font-family:"Helvetica Neue" , Arial;font-size:12pt');
      expect(written("font-family:'say \\22 hi\\22  /* not a comment */'")).toBe('font-family:"say \\"hi\\" /* not a comment */"');
      expect(written('transform:translate(10,20) rotate(-45deg)/**/scale(1e1)')).toBe('transform:translate(10 , 20) rotate(-45deg) scale(1e1)');
      expect(written('fill:red/**/blue')).toBe('fill:red blue');
      expect(written('stroke-dasharray:1,2 3;display:none')).toBe('stroke-dasharray:1 , 2 3;display:none');
      expect(written('')).toBe('');
      // In the document: no comment and no escape is left in what the drawing gets.
      const checked = checkedSvg(logo('/* a */f\\69ll:#0a6/* b */;stroke:#000'), strict);
      expect(checked.ok && checked.svg).toContain('style="fill:#0a6;stroke:#000"');
      // Checking what is drawn gives the same document again.
      expect(checked.ok && checkedSvg(checked.svg, strict)).toEqual(checked);
    });

    it.each([
      ['paint and stroke', 'fill:#0a6;stroke:rgb(0,0,0);stroke-width:4;stroke-linejoin:round;stroke-opacity:.5'],
      ['a comment and escapes', '/* brand */ f\\69ll : #0A6 ; opacity:0.5'],
      ['a transform', 'fill:#c00;transform:translate(10px, 5px) rotate(10deg)'],
      ['a dash pattern', 'fill:none;stroke:#000;stroke-width:3;stroke-dasharray:6,3;stroke-linecap:round'],
      ['hidden', 'display:none'],
    ])('draws an honest style as it came in: %s', async (_name, style) => {
      const checked = checkedSvg(logo(style), strict);
      if (!checked.ok) throw new Error(checked.reason);
      expect((await pixels(checked.svg)).equals(await pixels(logo(style)))).toBe(true);
    });
  });

  describe('logos of real senders', () => {
    const pem = (name: string) => readFileSync(path.join(__dirname, 'fixtures', 'bimi', `${name}.pem`), 'utf8');
    const NOW = Date.UTC(2026, 9, 29);

    it('accepts the logo in CNN\'s mark certificate and draws it as it came in', async () => {
      const result = await validateMarkCertificate(pem('cnn-vmc'), { domains: ['cnn.com'], selector: 'default', roots: bimiRoots(), now: NOW });
      if (!result.ok) throw new Error(result.reason);
      for (const options of [{ strictProfile: false }, strict]) {
        const checked = checkedSvg(result.mark.svg, options);
        if (!checked.ok) throw new Error(checked.reason);
        expect((await pixels(checked.svg)).equals(await pixels(result.mark.svg))).toBe(true);
      }
    });
  });
});

describe('what a logo may cost to check and draw', () => {
  /**
   * A sender logo is fetched from an address the sender's DNS names, checked and drawn on the server.
   * Two rules:
   *  1. The check accepts only what the SVG Tiny PS profile allows. Filters, masks, patterns, styles
   *     and a <use> that multiplies itself are refused before anything is drawn.
   *  2. Drawing never holds the server up. rasterize() gives up on a logo that would draw for a long
   *     time, and while logos are being drawn the rest of the process still reads files.
   *
   * Rule 2 is tested on rasterize() itself, with a logo the check of rule 1 refuses, because the
   * drawing must be bounded whatever the check lets through. It asserts on what happened and in which
   * order, not on durations; the 15 s below is only how long the test waits before it calls a drawing
   * "still running".
   */

  const HEAD = '<svg xmlns="http://www.w3.org/2000/svg" version="1.2" baseProfile="tiny-ps" viewBox="0 0 100 100"><title>Brand</title>';
  const TAIL = '</svg>';
  const FILTER = '<filter id="f" x="0" y="0" width="1" height="1"><feTurbulence baseFrequency="0.9" numOctaves="12"/></filter>';

  /** `10 ** levels` uses of one filtered group: the cost grows with the number of uses, the size hardly. */
  function filteredUses(levels: number): string {
    let defs = '<g id="a0" filter="url(#f)"><rect width="100" height="100" fill="#f00"/></g>';
    for (let i = 1; i <= levels; i++) defs += `<g id="a${i}">${`<use href="#a${i - 1}"/>`.repeat(10)}</g>`;
    return `${HEAD}${FILTER}<defs>${defs}</defs><use href="#a${levels}"/>${TAIL}`;
  }

  /** 10^12 uses of a plain rectangle. */
  function plainUses(): string {
    let defs = '<g id="a0"><rect width="1" height="1"/></g>';
    for (let i = 1; i <= 12; i++) defs += `<g id="a${i}">${`<use href="#a${i - 1}"/>`.repeat(10)}</g>`;
    return `${HEAD}<defs>${defs}</defs><use href="#a12"/>${TAIL}`;
  }

  const refused = (svg: string) => checkSvg(svg, { strictProfile: true }) !== null;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  describe('the check of a self-published logo', () => {
    it('refuses filters', () => {
      expect(Buffer.byteLength(filteredUses(5))).toBeLessThan(32 * 1024);
      expect(refused(filteredUses(5))).toBe(true);
      expect(refused(`${HEAD}${FILTER}<rect width="100" height="100" filter="url(#f)"/>${TAIL}`)).toBe(true);
    });

    it('refuses a logo that multiplies itself through nested <use>', () => {
      expect(refused(plainUses())).toBe(true);
    });

    it.each([
      ['mask', '<mask id="m"><rect width="100" height="100" fill="#fff"/></mask><rect width="100" height="100" mask="url(#m)"/>'],
      ['pattern', '<pattern id="p" width="1" height="1" patternUnits="userSpaceOnUse"><rect width="1" height="1"/></pattern><rect width="100" height="100" fill="url(#p)"/>'],
      ['clipPath', '<clipPath id="c"><rect width="10" height="10"/></clipPath><rect width="100" height="100" clip-path="url(#c)"/>'],
      ['symbol', '<symbol id="s"><rect width="10" height="10"/></symbol><use href="#s"/>'],
      ['marker', '<marker id="k"><rect width="1" height="1"/></marker><path d="M0 0L9 9" marker-end="url(#k)"/>'],
      ['an element in upper case', '<FILTER id="f"><feFlood/></FILTER><rect width="100" height="100"/>'],
      ['an element with a namespace prefix', '<svg:filter id="f"><svg:feFlood/></svg:filter><rect width="100" height="100"/>'],
      ['a style sheet', '<style>rect { filter: url(#f) }</style><rect width="100" height="100"/>'],
    ])('refuses %s, which the profile does not have', (_name, body) => {
      expect(refused(`${HEAD}${body}${TAIL}`)).toBe(true);
    });

    it('refuses a style attribute that asks for a filter', () => {
      expect(refused(`${HEAD}${FILTER}<rect width="100" height="100" style="fill:#f00; filter:url(#f)"/>${TAIL}`)).toBe(true);
      expect(refused(`${HEAD}<rect width="100" height="100" style="filter: url(#f)"/>${TAIL}`)).toBe(true);
    });

    it('refuses a <use> of something that leads back to it', () => {
      expect(refused(`${HEAD}<defs><g id="a"><use href="#b"/></g><g id="b"><use href="#a"/></g></defs><use href="#a"/>${TAIL}`)).toBe(true);
      expect(refused(`${HEAD}<g id="self"><rect width="1" height="1"/><use href="#self"/></g>${TAIL}`)).toBe(true);
    });

    it('refuses nested <use> written with xlink:href', () => {
      const body = '<defs><g id="a0"><rect width="1" height="1"/></g><g id="a1"><use xlink:href="#a0"/><use xlink:href="#a0"/></g></defs><use xlink:href="#a1"/>';
      expect(refused(`${HEAD}${body}${TAIL}`)).toBe(true);
    });

    // Control: what the profile allows still passes, a plain <use> of a shape included.
    it('still accepts shapes, gradients, groups and one plain <use>', () => {
      const body = '<defs><linearGradient id="g"><stop offset="0" stop-color="#06c"/><stop offset="1" stop-color="#0cf"/></linearGradient>'
        + '<circle id="dot" cx="5" cy="5" r="5"/></defs><g><rect width="100" height="100" fill="url(#g)"/><use href="#dot" x="40" y="40"/>'
        + '<path d="M10 10L90 90"/><text x="10" y="50">B</text></g>';
      expect(checkSvg(`${HEAD}${body}${TAIL}`, { strictProfile: true })).toBeNull();
    });
  });

  describe('drawing a logo', () => {
    // Shorter than the 2 s in production, which the test would wait out.
    const deadline = drawDeadline.ms;
    beforeAll(() => { drawDeadline.ms = 500; });
    afterAll(() => { drawDeadline.ms = deadline; });

    it('gives up on a logo that draws for a long time, and file reads go on meanwhile', async () => {
      const events: string[] = [];
      const drawings = [1, 2, 3, 4].map((n) => Promise.race([
        rasterize(filteredUses(3)).then(() => 'drawn', () => 'gave up'),
        sleep(15_000).then(() => 'still running'),
      ]).then((outcome) => { events.push(`drawing ${n}`); return outcome; }));

      // Something else in the process that needs a thread from the shared pool.
      await sleep(300);
      const read = readFile(__filename).then(() => { events.push('file read'); });

      const outcomes = await Promise.all(drawings);
      await read;

      expect(outcomes).toEqual(['gave up', 'gave up', 'gave up', 'gave up']);
      expect(events[0]).toBe('file read');
    }, 180_000);
  });
});

describe('what the checks cost for large input', () => {
  // checkSvg runs on the server's own thread for every sender logo it fetches, before anything is
  // cached, and splitPem for every mark certificate. Their cost must grow in step with the input's size. The test compares an input with one four
  // times as large: linear work takes about 4 times as long, quadratic work about 16 times. It asserts
  // on that factor only, never on milliseconds.

  /** Best of three runs, in ms. */
  function best(run: () => void): number {
    let ms = Infinity;
    for (let i = 0; i < 3; i++) {
      const t0 = performance.now();
      run();
      ms = Math.min(ms, performance.now() - t0);
    }
    return ms;
  }

  /**
   * How many times longer the work takes for four times the input. The small size is doubled until
   * one run is long enough to measure or the cap is reached, so the answer does not depend on how
   * fast the machine is. The 1 ms added to both sides keeps two unmeasurably short runs at about 1.
   */
  function growthFactor(run: (n: number) => void, start: number, cap: number): number {
    let n = start;
    while (n * 8 <= cap && best(() => run(n)) < 20) n *= 2;
    // Another worker taking the core mid-measurement spoils a reading, upwards or downwards. A low
    // first reading is taken as it is, otherwise the median of three counts.
    const reading = () => {
      const small = best(() => run(n));
      const large = best(() => run(n * 4));
      return (large + 1) / (small + 1);
    };
    const first = reading();
    if (first < 6) return first;
    return [first, reading(), reading()].sort((a, b) => a - b)[1];
  }

  const ROOT = '<svg baseProfile="tiny-ps" viewBox="0 0 1 1">';

  const cases: Record<string, (n: number) => string> = {
    'one long word inside the root tag': (n) => `<svg ${'a'.repeat(n)}>`,
    'a run of "<" with no ">"': (n) => `${ROOT}${'<'.repeat(n)}`,
    'a long title that never closes': (n) => `${ROOT}<title>${'a '.repeat(n / 2)}`,
    'many attributes with no value': (n) => `<svg ${'a '.repeat(n / 2)}>`,
    'a long run of spaces before "="': (n) => `<svg a${' '.repeat(n)}="1"><title>x</title></svg>`,
    'a comment that never closes': (n) => `${ROOT}<!--${'a-'.repeat(n / 2)}`,
    'a CDATA section that never closes': (n) => `${ROOT}<title><![CDATA[${'a]'.repeat(n / 2)}`,
    'many attributes on one tag': (n) => `${ROOT}<rect${Array.from({ length: Math.floor(n / 12) }, (_, i) => ` a${i}="1"`).join('')}/></svg>`,
    'a style with a string that never closes': (n) => `${ROOT}<rect style="font-family:'${'/*'.repeat(n / 2)}"/></svg>`,
    'a style of many comments': (n) => `${ROOT}<rect style="fill:#06c${'/**/'.repeat(n / 4)}"/></svg>`,
    'a style of many escapes': (n) => `${ROOT}<rect style="font-family:${'\\41 '.repeat(n / 4)}"/></svg>`,
    'a style of many declarations': (n) => `${ROOT}<rect style="${'fill:#06c;'.repeat(n / 10)}"/></svg>`,
    'a style with a long list': (n) => `${ROOT}<rect style="stroke-dasharray:${'1,'.repeat(n / 2)}1"/></svg>`,
    'a style of functions that never close': (n) => `${ROOT}<rect style="fill:${'rgb('.repeat(n / 4)}"/></svg>`,
  };

  describe('checkSvg on a self-published logo up to the size limit', () => {
    // The largest input stays inside the limit for a self-published logo.
    const cap = MAX_SELF_ASSERTED_BYTES - 100;

    for (const [name, make] of Object.entries(cases)) {
      it(`costs in step with the size: ${name}`, () => {
        expect(Buffer.byteLength(make(cap))).toBeLessThanOrEqual(MAX_SELF_ASSERTED_BYTES);
        const factor = growthFactor((n) => { checkSvg(make(n), { strictProfile: true }); }, 500, cap);
        expect(factor).toBeLessThan(8);
      });
    }
  });

  describe('splitPem on a mark certificate bundle up to the size limit', () => {
    // What the lookup reads from an evidence address at most (MAX_PEM_BYTES in lookup.ts).
    const cap = 128 * 1024;
    const BEGIN = '-----BEGIN CERTIFICATE-----\n';

    it('costs in step with the size: many BEGIN lines with no END', () => {
      const make = (n: number) => BEGIN.repeat(Math.floor(n / BEGIN.length));
      expect(Buffer.byteLength(make(cap))).toBeLessThanOrEqual(cap);
      const factor = growthFactor((n) => { splitPem(make(n)); }, 2000, cap);
      expect(factor).toBeLessThan(8);
    });
  });
});
