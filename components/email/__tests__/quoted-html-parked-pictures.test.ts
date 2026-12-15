import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import { useSettingsStore } from '@/stores/settings-store';
import { QuotedHtml, buildQuotedHtmlBlock, serializeEditorContent } from '../quoted-html';

// A reply quotes the original with its remote pictures parked: nothing loads
// in the app document. A parked picture has no source, and the browser drew
// its broken-image icon with the alt text there. It is hidden, as the viewer
// hides a blocked picture; the reply still carries its address.

const ORIGINAL = '<p>Remote pic: <img src="https://pics.example/p.png" alt="remote"></p>';

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
  useSettingsStore.setState({ externalContentPolicy: 'ask' } as never);
});

function quote(remoteAllowed: boolean) {
  const element = document.createElement('div');
  document.body.appendChild(element);
  editor = new Editor({
    element,
    extensions: [Document, Paragraph, Text, QuotedHtml],
    content: buildQuotedHtmlBlock(ORIGINAL, { remoteAllowed }),
  });
  const shadow = element.querySelector('.quoted-html-island')!.shadowRoot!;
  const img = shadow.querySelector('img')!;
  const hidden = Array.from(shadow.querySelectorAll('style'))
    .map((style) => style.textContent ?? '')
    .some((css) => css.includes('display:none') && img.matches(css.slice(0, css.indexOf('{'))));
  return { img, hidden };
}

describe('a remote picture in the quoted original', () => {
  it('is hidden while parked, not drawn as a broken image', () => {
    useSettingsStore.setState({ externalContentPolicy: 'ask' } as never);
    const { img, hidden } = quote(false);
    expect(img.hasAttribute('src')).toBe(false);
    expect(hidden).toBe(true);
  });

  it('still goes out with its own address', () => {
    useSettingsStore.setState({ externalContentPolicy: 'ask' } as never);
    quote(false);
    expect(serializeEditorContent(editor!)).toContain('src="https://pics.example/p.png"');
  });

  it('shows when the sender may load remote content', () => {
    useSettingsStore.setState({ externalContentPolicy: 'allow' } as never);
    const { img, hidden } = quote(true);
    expect(img.getAttribute('src')).toBe('https://pics.example/p.png');
    expect(hidden).toBe(false);
  });
});
