/**
 * The browser closes an unclosed function at the end of a style, so an
 * image-set() without its `)` still names a picture: blocked mode takes it
 * out and counts it, as it does a closed one.
 */
import { describe, expect, it } from 'vitest';
import { sanitizeEmailBodyForIframe } from '../email-sanitization';
import { stripExternalStyleSheetCss } from '../email-external-resources';

describe('an unclosed image-set() in blocked mode', () => {
  for (const style of [
    'background:-webkit-image-set("https://t.example/q" 1x',
    "background:image-set('https://t.example/q' 1x",
    'background:image-set(url(https://t.example/q) 1x',
    'color:red;background-image:-webkit-image-set("https://t.example/q" 1x, "https://t.example/r" 2x',
    // A function left open inside it is closed at the end as well.
    'background-image:image-set("https://t.example/q" calc(2x',
    'background-image:-webkit-image-set("https://t.example/q" calc(1x',
    'background-image:image-set("https://t.example/q" type("image/png"',
    'background-image:image-set("https://t.example/q" calc(min(2x',
    // So is a string.
    'background-image:image-set("https://t.example/q',
    "background-image:image-set('a.png' 1x, 'https://t.example/q",
  ]) {
    it(style, () => {
      const { html, blockedExternalContent } = sanitizeEmailBodyForIframe(`<div style="${style.replace(/"/g, '&quot;')}">x</div>`, true);
      const div = document.createElement('div');
      div.innerHTML = html;
      expect(div.firstElementChild?.getAttribute('style') ?? '').not.toContain('t.example');
      expect(blockedExternalContent).toBe(true);
    });
  }
});

describe('a closed image-set() in blocked mode', () => {
  const sanitized = (style: string) => {
    const result = sanitizeEmailBodyForIframe(`<div style="${style.replace(/"/g, '&quot;')}">x</div>`, true);
    const div = document.createElement('div');
    div.innerHTML = result.html;
    return { kept: div.firstElementChild?.getAttribute('style') ?? '', blocked: result.blockedExternalContent };
  };

  it('ends at its own bracket, whatever its strings and nested functions hold', () => {
    const { kept, blocked } = sanitized('background-image:image-set("https://t.example/a)b" calc(1x * (1 + 1)));color:red');
    expect(kept).not.toContain('t.example');
    expect(kept.replace(/\s/g, '')).toContain('color:red');
    expect(blocked).toBe(true);
  });

  it('leaves one that names only attached pictures as it is', () => {
    const { kept, blocked } = sanitized('background-image:image-set("cid:a" 1x, url(cid:b) 2x);color:red');
    expect(kept).toContain('cid:a');
    expect(kept).toContain('cid:b');
    expect(blocked).toBe(false);
  });
});

describe('an escaped quote, bracket or line break in a string', () => {
  const blocked = (html: string) => sanitizeEmailBodyForIframe(html, true);
  const styleOf = (html: string) => {
    const div = document.createElement('div');
    div.innerHTML = html;
    return div.querySelector('div')?.getAttribute('style')?.replace(/\s/g, '') ?? '';
  };

  for (const [label, name] of [
    ['a backslash and the quote', String.raw`x\"y.png`],
    ['the quote as a number', String.raw`x\22 y.png`],
    ['a closing bracket', String.raw`x\)y.png`],
    ['a bracket as a number', String.raw`x\29 y.png`],
  ] as const) {
    it(`keeps the declarations after an image-set() whose string holds ${label}`, () => {
      const style = `background-image:image-set("https://t.example/a.png" 1x, "${name}" 2x);color:red;font-weight:bold`;
      const { html, blockedExternalContent } = blocked(`<div style='${style}'>x</div>`);
      const kept = styleOf(html);
      expect(kept).not.toContain('t.example');
      expect(kept).toContain('color:red');
      expect(kept).toContain('font-weight:bold');
      expect(blockedExternalContent).toBe(true);
    });

    it(`keeps the rules after an image-set() whose string holds ${label}`, () => {
      const sheet = [
        `.a{background-image:image-set("https://t.example/a.png" 1x, "${name}" 2x)}`,
        '.b{color:red}',
        '.c{border:1px solid rgb(0,0,0)}',
      ].join('\n');
      const cleaned = stripExternalStyleSheetCss(sheet);
      expect(cleaned).not.toContain('t.example');
      expect(cleaned).toContain('.b{color:red}');
      expect(cleaned).toContain('.c{border:1px solid rgb(0,0,0)}');
    });
  }

  it('blocks an address written with an escaped line break in it', () => {
    const { html, blockedExternalContent } = blocked(String.raw`<div style='background-image:image-set("https://t.exa\a mple/q" 1x);color:red'>x</div>`);
    expect(styleOf(html)).not.toContain('image-set("https');
    expect(blockedExternalContent).toBe(true);
  });

  it('reads an escape that names no character without failing', () => {
    for (const escape of [String.raw`\110000`, String.raw`\FFFFFF`, String.raw`\D800`]) {
      const { html, blockedExternalContent } = blocked(`<div style='color:${escape} red;background:url(https://t.example/q)'>x</div>`);
      expect(styleOf(html), escape).not.toContain('t.example');
      expect(blockedExternalContent, escape).toBe(true);
    }
  });

  it('keeps an address with an escaped bracket in one piece', () => {
    const { html, blockedExternalContent } = blocked(String.raw`<div style='background:url(https://t.example/a\)b);color:red'>x</div>`);
    const kept = styleOf(html);
    expect(kept).not.toContain('t.example');
    expect(kept).not.toContain('b)');
    expect(kept).toContain('color:red');
    expect(blockedExternalContent).toBe(true);
  });
});

describe('an escape only an old browser read as nothing', () => {
  const kept = (style: string) => {
    const { html } = sanitizeEmailBodyForIframe(`<div style='${style}'>x</div>`, true);
    const div = document.createElement('div');
    div.innerHTML = html;
    return div.querySelector('div')?.getAttribute('style') ?? '';
  };

  it('stays one when the style is written back', () => {
    // `600px\9` is no length to a browser of today; `600px` would be.
    const width = kept(String.raw`width:600px\9;background:url(https://t.example/q)`);
    expect(width).not.toContain('t.example');
    expect(width).not.toMatch(/width:600px\s*(;|$)/);
    const colour = kept(String.raw`color:red\0;background:url(https://t.example/q)`);
    expect(colour).not.toMatch(/color:red\s*(;|$)/);
    const spaced = kept(String.raw`font-family:a\20 b;background:url(https://t.example/q)`);
    expect(spaced).not.toMatch(/font-family:a b/);
  });
});
