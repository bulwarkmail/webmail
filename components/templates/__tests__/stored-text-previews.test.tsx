/**
 * Previews in the app page of texts kept for later (templates, signatures,
 * the out-of-office reply) load nothing but attached and inline pictures,
 * whoever wrote the text: the page can't tell a text the user wrote from one
 * a plugin stored before plugin text was cleaned on write.
 */
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import React from 'react';
import { sanitizeEmailHtmlForPreview, sanitizeSignatureHtmlForPreview } from '@/lib/email-sanitization';
import { scanDeclarations } from '@/lib/style-declarations';
import { TemplateBodyPreview } from '../template-body-preview';

const STORED = [
  '<p style="color:#123;background:url(https://elsewhere.example/a.png)">Hello</p>',
  '<img src="https://elsewhere.example/b.png" alt="logo">',
  '<img srcset="https://elsewhere.example/c.png 2x">',
  '<table background="https://elsewhere.example/d.png"><tbody><tr><td background="//elsewhere.example/e.png">x</td></tr></tbody></table>',
  '<img src="/api/account/avatar">',
  '<img src="cid:logo@mail">',
  '<img src="data:image/png;base64,iVBORw0KGgo=">',
].join('');

/** Every address an element of `root` would load, read as the browser reads it. */
function loads(root: ParentNode): string[] {
  const out: string[] = [];
  root.querySelectorAll('*').forEach((el) => {
    for (const attr of ['src', 'srcset', 'background', 'poster']) {
      const value = el.getAttribute(attr);
      if (value) out.push(value);
    }
    const style = el.getAttribute('style');
    if (style) for (const d of scanDeclarations(style)) out.push(...d.urls, ...d.imageStrings);
  });
  return out;
}

function parse(html: string): HTMLElement {
  const div = document.createElement('div');
  div.innerHTML = html;
  return div;
}

describe('previews of stored texts', () => {
  for (const [name, sanitize] of [
    ['template and out-of-office preview', sanitizeEmailHtmlForPreview],
    ['signature preview', sanitizeSignatureHtmlForPreview],
  ] as const) {
    it(`${name} loads only attached and inline pictures`, () => {
      const out = parse(sanitize(STORED));
      const addresses = loads(out);
      expect(addresses.filter((a) => /elsewhere|\/api\//.test(a))).toEqual([]);
      // A signature's display has never shown cid: pictures (only https:
      // and inline ones); templates and replies show them.
      if (sanitize === sanitizeEmailHtmlForPreview) expect(addresses).toContain('cid:logo@mail');
      expect(addresses).toContain('data:image/png;base64,iVBORw0KGgo=');
      expect(out.textContent).toContain('Hello');
      expect(out.innerHTML).toContain('color:#123');
    });
  }

  it('the template preview renders through it', () => {
    const { container } = render(<TemplateBodyPreview template={{ isHTML: true, body: STORED }} />);
    expect(loads(container).filter((a) => /elsewhere|\/api\//.test(a))).toEqual([]);
  });

  it('keeps what the text positions inside the preview, which still scrolls', () => {
    const { container } = render(<TemplateBodyPreview template={{ isHTML: true, body: '<div style="position:fixed;inset:0">x</div>' }} />);
    expect((container.firstChild as HTMLElement).className.split(' ')).toEqual(expect.arrayContaining(['relative', 'overflow-auto', '[contain:paint]']));
  });
});
