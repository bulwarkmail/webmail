import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import { ResizableImage } from '../resizable-image';

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
});

function load(html: string): Editor {
  editor = new Editor({ extensions: [Document, Paragraph, Text, ResizableImage], content: html });
  return editor;
}

const widthOf = (e: Editor) => e.state.doc.firstChild?.firstChild?.attrs.width;

describe('image width', () => {
  it('survives the editor reading back its own output', () => {
    const first = load('<p><img src="cid:a" width="120"></p>').getHTML();
    expect(first).toContain('width: 120px');
    editor?.destroy();
    const again = load(first);
    expect(widthOf(again)).toBe(120);
    expect(again.getHTML()).toBe(first);
  });

  it('is read from the attribute or from a pixel style', () => {
    expect(widthOf(load('<p><img src="cid:a" width="48"></p>'))).toBe(48);
    editor?.destroy();
    expect(widthOf(load('<p><img src="cid:a" style="width: 64.4px; max-width: 100%;"></p>'))).toBe(64);
  });

  it('is left unset for a width that is not in pixels', () => {
    expect(widthOf(load('<p><img src="cid:a" style="width: 50%"></p>'))).toBeNull();
    editor?.destroy();
    expect(widthOf(load('<p><img src="cid:a" width="100%"></p>'))).toBeNull();
    editor?.destroy();
    expect(widthOf(load('<p><img src="cid:a"></p>'))).toBeNull();
  });
});
