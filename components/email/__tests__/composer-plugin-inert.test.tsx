import { afterEach, expect, it, vi } from 'vitest';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import { Editor } from '@tiptap/core';
import { readOwnContent, readSelection, replaceOwnContent } from '@/lib/plugin-sandbox/composer-edit';
import { ResizableImage } from '../resizable-image';

const PICTURE = 'https://pictures.example/a.png';

afterEach(() => vi.restoreAllMocks());

it('loads no picture when a plugin reads the message or writes it', () => {
  const Image = ResizableImage.extend({ addNodeView: () => () => ({ dom: document.createElement('span') }) });
  const editor = new Editor({ element: document.createElement('div'), extensions: [Document, Paragraph, Text, Image], content: `<p>a<img src="${PICTURE}"></p>` });
  editor.commands.selectAll();
  // One made in the app's own document loads at once.
  const loaded: string[] = [];
  const set = Element.prototype.setAttribute;
  vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (this: Element, name: string, value: string) {
    if (this.tagName === 'IMG' && this.ownerDocument === document && name === 'src') loaded.push(value);
    set.call(this, name, value);
  });
  const parsed: Array<globalThis.Document | null> = [];
  const inner = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML')!;
  vi.spyOn(Element.prototype, 'innerHTML', 'set').mockImplementation(function (this: Element, value: string) {
    parsed.push(this.ownerDocument);
    inner.set!.call(this, value);
  });

  expect(readOwnContent(editor).html).toContain(PICTURE);
  expect(readSelection(editor).html).toContain(PICTURE);
  expect(replaceOwnContent(editor, `<p>b<img src="${PICTURE}"></p>`)).toBe(true);
  expect(editor.getText()).toContain('b');
  expect(loaded).toEqual([]);
  expect(parsed.length).toBeGreaterThan(0);
  expect(parsed).not.toContain(document);
  editor.destroy();
});
