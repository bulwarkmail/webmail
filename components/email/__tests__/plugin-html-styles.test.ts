/**
 * HTML a plugin hands the composer, a template, a signature or the
 * out-of-office reply renders in the app's own page. The composer's editor
 * keeps a paragraph's inline style, so the plugin sanitiser is what keeps a
 * style from loading anything from another origin; the tests run its output
 * through the editor too.
 */
import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Paragraph from '@tiptap/extension-paragraph';
import { styledBlockAttributes } from '../styled-block-attributes';
import { transformStyleAttribute } from 'lightningcss';
import { sanitizePluginBodyHtml } from '@/lib/email-sanitization';

const ComposerParagraph = Paragraph.extend({
  addAttributes() {
    return { ...this.parent?.(), ...styledBlockAttributes };
  },
});

function editorHtml(content: string): string {
  const editor = new Editor({ extensions: [StarterKit.configure({ paragraph: false }), ComposerParagraph], content });
  const html = editor.getHTML();
  editor.destroy();
  return html;
}

describe('styles in plugin HTML', () => {
  it('loads nothing from another origin once sanitised, also through the editor', () => {
    const hostile = [
      '<p style="color:red;background:url(https://elsewhere.example/a.png)">a</p>',
      '<p style="background-image:url(\'//elsewhere.example/b.png\')">b</p>',
      '<p style="background:u\\72l(https://elsewhere.example/c.png)">c</p>',
      '<p style="background:url/**/(https://elsewhere.example/d.png)">d</p>',
      '<p style="background:image-set(\'https://elsewhere.example/e.png\' 1x)">e</p>',
      '<p style="background:-webkit-image-set(url(https://elsewhere.example/f.png) 1x)">f</p>',
      '<p style="list-style:url(&quot;https://elsewhere.example/g.png&quot;)">g</p>',
      '<p style="background:url(data:image/svg+xml;base64,PHN2Zy8+)">h</p>',
      '<table><tbody><tr><td style="background:url(https://elsewhere.example/i.png)">i</td></tr></tbody></table>',
    ].join('');
    const clean = sanitizePluginBodyHtml(hostile);
    expect(clean).not.toMatch(/elsewhere\.example|svg\+xml/);
    expect(editorHtml(clean)).not.toMatch(/elsewhere\.example|svg\+xml/);
  });

  it('loads nothing from another origin whatever form the style takes', () => {
    const E = 'https://evil.example/x';
    const styles = [
      // A `/*` inside an unquoted url() or a string is not a comment.
      `background-image:url(cid:a/*), url(${E})`,
      String.raw`background-image:url(cid:a\2f\2a), url(${E})`,
      `background-image:image-set("cid:a/*" 1x), url(${E})`,
      // image-set() mixing url() and strings, in either spelling.
      `background-image:image-set(url(cid:a) 1x, "${E}" 2x)`,
      `background-image:-webkit-image-set(url(cid:a) 1x, '${E}' 2x)`,
      // A value that only exists when the page applies the style.
      `--u:"${E}";background-image:image-set(var(--u) 1x)`,
      `background-image:var(--u)`,
      `background-image:env(--u)`,
      `background-image:attr(data-u url)`,
      `--u:url(${E})`,
      // Escapes and spellings of url.
      String.raw`background:\75rl(${E})`,
      String.raw`background:u\72l(${E})`,
      String.raw`background:\000075rl(${E})`,
      String.raw`background:\75 rl(${E})`,
      `background:URL(${E})`,
      `background:url(\n  ${E}\n)`,
      String.raw`background:url("\68ttps://evil.example/x")`,
      String.raw`background:url(\68ttps://evil.example/x)`,
      `background:url/**/(${E})`,
      `background:/**/url(${E})`,
      `background:url(${E}`,
      `background:url("${E}`,
      String.raw`background:url(cid:a\29 , url(${E}))`,
      // Other ways to load a picture.
      `background:-webkit-cross-fade(url(cid:a), url(${E}), 50%)`,
      `background:cross-fade(url(${E}) 50%, url(cid:a))`,
      `background:image("${E}")`,
      `background:src("${E}")`,
      `list-style:url(${E})`,
      `list-style-image:url(${E})`,
      `cursor:url(${E}), auto`,
      `mask:url(${E})`,
      `-webkit-mask-image:url(${E})`,
      `filter:url(${E}#x)`,
      `border-image:url(${E}) 30 round`,
      `content:url(${E})`,
      `shape-outside:url(${E})`,
      `behavior:url(${E})`,
      `-moz-binding:url(${E}#x)`,
      `@import url(${E})`,
      // Read differently by the browser than complete text would be.
      `background:url(cid:a) /* unclosed`,
      `background:url(cid:a);content:"unclosed`,
    ];
    for (const style of styles) {
      const html = `<p style="${style.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">x</p><img src="cid:a" style="${style.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}">`;
      const clean = sanitizePluginBodyHtml(html);
      expect(clean, style).not.toMatch(/evil\.example|68ttps|var\(|env\(|attr\(/);
      expect(editorHtml(clean), style).not.toMatch(/evil\.example|68ttps/);
    }
  });

  it('keeps colours, layout and the images the plugin attached', () => {
    const clean = sanitizePluginBodyHtml([
      '<p style="color:#123456;margin:0 0 8px;font-weight:bold">a</p>',
      '<p style="background:url(cid:logo@plugin) no-repeat;padding:4px">b</p>',
      '<p style="background-image:url(\'data:image/png;base64,iVBORw0KGgo=\')">c</p>',
    ].join(''));
    expect(clean).toContain('color:#123456;margin:0 0 8px;font-weight:bold');
    expect(clean).toContain('url(cid:logo@plugin) no-repeat;padding:4px');
    expect(clean).toContain("url('data:image/png;base64,iVBORw0KGgo=')");
  });

  it('reads a no-break space before cid: as the URL parser does, a relative path', () => {
    for (const style of [
      'background:url( cid:x/../../../api/x)',
      'background:url(" cid:x/../../../api/x")',
      'background:url(﻿cid:x/../../../api/x)',
      String.raw`background:url(\a0 cid:x/../../../api/x)`,
    ]) {
      expect(sanitizePluginBodyHtml(`<p style="${style.replace(/"/g, '&quot;')}">x</p>`), style).not.toContain('api/x');
    }
  });

  it('keeps the rest of a style when one part goes', () => {
    expect(sanitizePluginBodyHtml('<p style="color:red;background:url(https://elsewhere.example/a.png);padding:2px">x</p>'))
      .toBe('<p style="color:red;padding:2px">x</p>');
  });
});

/**
 * What comes right before a function decides how the browser reads it: after
 * a number (`1url(`) or a `#` it is a unit or a hash and a plain bracket, in
 * which `/*` starts a comment. Read any other way, a later declaration hides.
 */
const PREFIXES = [
  '', ' ', '\t', '#', '##', '1', '9', '.5', '-1', '+1', '1e3', '1e', '1%', '-', '--', '+', '.', String.raw`\\`, String.raw`\31 `,
  '@', '!', '%', '$', '&', '*', ',', ':', '=', '>', '<', '?', '^', '_', '|', '~', '(', ')', '[', ']', '{', '}', '/', '/**/',
  'é', ' ', 'x', 'u', '"', "'", '<!--', '-->',
];
const FUNCTIONS = ['url', 'URL', String.raw`\75 rl`, 'src', 'image-set', '-webkit-image-set', 'expression'];

/**
 * What a style attribute would load, read by a CSS parser that is not ours
 * (lightningcss, the parser Firefox's is built on). The sanitiser's own
 * scanner can't be the judge here: where it misreads, it would agree with
 * itself.
 */
function loadsOf(style: string): string[] {
  const { dependencies } = transformStyleAttribute({ code: Buffer.from(style), analyzeDependencies: true, errorRecovery: true });
  return (dependencies ?? []).map((dependency) => ('url' in dependency ? dependency.url : dependency.type));
}

/** The style attribute of the first element of sanitized HTML, or '' without one. */
function keptStyle(html: string): string {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div.firstElementChild?.getAttribute('style') ?? '';
}

describe('a function after a number, a hash or any other character', () => {
  const attr = (style: string) => style.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

  it('reads the review cases as the browser does', () => {
    for (const style of [
      'a:#url(cid:b/*);"*/);background-image:url(https://evil.example/x);"',
      'a:1url(cid:b/*);"*/);background-image:url(https://evil.example/x);"',
      'a:.5url(cid:b/*);"*/);background-image:url(https://evil.example/x);"',
      'a:-1url(cid:b/*);"*/);background-image:url(https://evil.example/x);"',
      String.raw`a:1\75 rl(cid:b/*);"*/);background-image:url(https://evil.example/x);"`,
      "a:#url(cid:b/*);'*/);background-image:url(https://evil.example/x);'",
      'color:red;x:#url(cid:b/*);"*/);background:url(https://evil.example/x) red;"',
      // `<!--` is a token of its own, so `url(` after it is a url, in which
      // `/*` and an escaped quote are part of the address.
      'a:<!--url(/*);background-image:url(https://evil.example/x);b:*/)',
      String.raw`a:<!--url(\""abc);background-image:url(https://evil.example/x);b:")`,
      String.raw`a:<!--\75 rl(/*);background-image:url(https://evil.example/x);b:*/)`,
      'color:red;a:<!--url(/*);background-image:url(https://evil.example/x);b:*/)',
      'a:-->url(/*);background-image:url(https://evil.example/x);b:*/)',
    ]) {
      expect(sanitizePluginBodyHtml(`<p style="${attr(style)}">x</p>`), style).not.toContain('evil.example');
    }
  });

  it('loads nothing from another origin whatever comes before the function', () => {
    for (const prefix of PREFIXES) {
      for (const fn of FUNCTIONS) {
        const styles = [
          // The address hides in what reads as a comment or a string when the
          // function is a url, and the other way round.
          `a:${prefix}${fn}(cid:b/*);"*/);background-image:url(https://evil.example/x);"`,
          `a:${prefix}${fn}(cid:b/*);'*/);background-image:url(https://evil.example/x);'`,
          `a:${prefix}${fn}(/*);background-image:url(https://evil.example/x);b:*/)`,
          String.raw`a:${prefix}${fn}(\""abc);background-image:url(https://evil.example/x);b:")`,
        ];
        for (const style of styles) {
          // What is left may still hold the words inside a string the browser
          // ignores; read as a browser's parser reads it, nothing may load them.
          const kept = keptStyle(sanitizePluginBodyHtml(`<p style="${attr(style)}">x</p>`));
          expect(loadsOf(kept).join(' '), `${style} -> ${kept}`).not.toContain('evil.example');
        }
      }
    }
    // About 2.6 s alone; in a batch under load it ran past the default 5 s.
  }, 60_000);

  it('drops a function the page would define itself', () => {
    expect(sanitizePluginBodyHtml('<p style="color:red;background:--pick(1)">x</p>')).toBe('<p style="color:red">x</p>');
  });
});
