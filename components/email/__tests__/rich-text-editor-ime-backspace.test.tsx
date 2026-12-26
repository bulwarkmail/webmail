import { act, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import React from 'react';
import type { Editor } from '@tiptap/core';

import { RichTextEditor } from '../rich-text-editor';

// Backspace in a Japanese IME shortens the text it is still composing. The
// browser makes that change in the page itself; writing to the text node
// while it does makes it commit the text and drop the composition (#2319).

let observer: MutationObserver | null = null;
afterEach(() => observer?.disconnect());

async function openEditor(content: string) {
  let editor: Editor | null = null;
  render(<RichTextEditor content={content} onChange={() => {}} onEditorReady={(ed) => { editor = ed as unknown as Editor; }} />);
  await waitFor(() => expect(editor).not.toBeNull());
  const ed = editor as unknown as Editor;
  // jsdom has no layout to scroll by.
  ed.view.setProps({ handleScrollToSelection: () => true });
  return ed;
}

/** The IME puts `text` in place of what the text node holds, with the caret at its end. */
async function compose(editor: Editor, node: Text, text: string) {
  await act(async () => {
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionupdate', { data: text, bubbles: true }));
    node.data = text;
    document.getSelection()!.collapse(node, text.length);
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
}

describe('Backspace while an IME is composing', () => {
  it.each([
    ['a paragraph', '<p>x</p>'],
    ['a list item', '<ul><li><p>x</p></li></ul>'],
    ['a table cell', '<table><tbody><tr><td><p>x</p></td></tr></tbody></table>'],
  ])('leaves the text being composed in %s to the browser', async (_where, content) => {
    const editor = await openEditor(content);
    const dom = editor.view.dom;
    const node = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT).nextNode() as Text;
    act(() => { editor.commands.setTextSelection(editor.view.posAtDOM(node, 1)); });
    act(() => { dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })); });
    await compose(editor, node, 'xあいう');
    expect(editor.state.doc.textContent).toBe('xあいう');

    const written: string[] = [];
    observer = new MutationObserver((records) => written.push(...records.map((r) => r.type)));
    observer.observe(dom, { subtree: true, childList: true, characterData: true });
    act(() => {
      dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Process', keyCode: 229, isComposing: true, bubbles: true, cancelable: true }));
    });
    await compose(editor, node, 'xあい');

    // Only the browser's own change.
    expect(written).toEqual(['characterData']);
    expect(node.isConnected).toBe(true);
    expect(editor.view.composing).toBe(true);
    expect(editor.state.doc.textContent).toBe('xあい');
  });
});
