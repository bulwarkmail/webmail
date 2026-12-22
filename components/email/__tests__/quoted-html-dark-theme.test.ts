import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import { QuotedHtml, buildQuotedHtmlBlock, serializeEditorContent } from '../quoted-html';

// Outlook on the web writes `color: rgb(0, 0, 0)` on every line of a mail.
// Quoted in a reply in a dark theme that was black text on the composer's
// dark page. The quote is now drawn inverted there, display only: the reply
// still goes out as the sender wrote it.

const OUTLOOK = '<div class="elementToProof" style="font-family: Aptos, Calibri, sans-serif; font-size: 12pt; color: rgb(0, 0, 0);">Hello from Outlook</div>';

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
  document.documentElement.classList.remove('dark');
  document.body.innerHTML = '';
});

function quotePage(writingAttrs: Record<string, string> = {}) {
  const writing = document.createElement('div');
  writing.setAttribute('data-composer-writing', '');
  for (const [name, value] of Object.entries(writingAttrs)) writing.setAttribute(name, value);
  const element = document.createElement('div');
  writing.appendChild(element);
  document.body.appendChild(writing);
  editor = new Editor({
    element,
    extensions: [Document, Paragraph, Text, QuotedHtml],
    content: buildQuotedHtmlBlock(OUTLOOK),
  });
  const shadow = element.querySelector('.quoted-html-island')!.shadowRoot!;
  const page = Array.from(shadow.children).find((el) => el.tagName === 'DIV') as HTMLElement;
  const css = Array.from(shadow.querySelectorAll('style')).map((s) => s.textContent ?? '').join('\n');
  return { page, css };
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(() => resolve(null)));

describe('the quoted original in a dark theme', () => {
  it('is drawn inverted, so black text from the sender is light', () => {
    document.documentElement.classList.add('dark');
    const { page, css } = quotePage();
    expect(page.hasAttribute('data-quote-dark')).toBe(true);
    expect(css).toContain('[data-quote-dark]{color:#1a1a1a;color-scheme:light;filter:invert(1) hue-rotate(180deg);}');
    // A <picture> around an <img> would turn its image back a second time.
    expect(css).not.toMatch(/data-quote-dark\] [^{]*picture/);
  });

  it('is left as it is in a light theme', () => {
    const { page } = quotePage();
    expect(page.hasAttribute('data-quote-dark')).toBe(false);
  });

  it('follows a switch between light and dark while the composer is open', async () => {
    const { page } = quotePage();
    document.documentElement.classList.add('dark');
    await Promise.resolve();
    expect(page.hasAttribute('data-quote-dark')).toBe(true);
    document.documentElement.classList.remove('dark');
    await Promise.resolve();
    expect(page.hasAttribute('data-quote-dark')).toBe(false);
  });

  it('is not inverted on the light page of "Always show emails in light mode"', async () => {
    document.documentElement.classList.add('dark');
    const { page } = quotePage({ 'data-light-paper': '' });
    await nextFrame();
    expect(page.hasAttribute('data-quote-dark')).toBe(false);
  });

  it('goes out exactly as the sender wrote it', () => {
    document.documentElement.classList.add('dark');
    quotePage();
    const sent = serializeEditorContent(editor!);
    expect(sent).toContain('color: rgb(0, 0, 0)');
    expect(sent).not.toContain('data-quote-dark');
    expect(sent).not.toContain('invert');
  });
});
