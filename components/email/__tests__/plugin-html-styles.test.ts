/**
 * HTML a plugin hands the composer, a template or the out-of-office reply
 * renders in the app's own page. The composer's editor keeps a paragraph's
 * inline style as it is, so the plugin sanitiser is what keeps a style from
 * loading anything from another origin.
 */
import { describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Paragraph from '@tiptap/extension-paragraph';
import { styledBlockAttributes } from '../styled-block-attributes';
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
  it('the editor keeps a paragraph style as it is given', () => {
    expect(editorHtml('<p style="background:url(https://elsewhere.example/a.png)">x</p>'))
      .toContain('background: url(&quot;https://elsewhere.example/a.png&quot;)');
  });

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

  it('keeps the rest of a style when one part goes', () => {
    expect(sanitizePluginBodyHtml('<p style="color:red;background:url(https://elsewhere.example/a.png);padding:2px">x</p>'))
      .toBe('<p style="color:red;padding:2px">x</p>');
  });
});
