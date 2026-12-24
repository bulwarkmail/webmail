import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import React from 'react';
import type { Editor } from '@tiptap/core';

import { RichTextEditor } from '../rich-text-editor';

// #2319: Backspace in a Japanese IME shortens the text it is still composing.
// ProseMirror reports that change to Tiptap's key handlers as a Backspace;
// the handlers dispatched an empty transaction, the editor redrew the old
// text and the browser committed the composition.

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

describe('IME composition in the rich text editor (#2319)', () => {
  it.each([
    ['a paragraph', '<p>x</p>'],
    ['a list item', '<ul><li><p>x</p></li></ul>'],
    ['a table cell', '<table><tbody><tr><td><p>x</p></td></tr></tbody></table>'],
  ])('leaves Backspace while composing in %s to the browser', async (_where, content) => {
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

    // Only the browser's own change: no redraw of the text node.
    expect(written).toEqual(['characterData']);
    expect(node.isConnected).toBe(true);
    expect(editor.view.composing).toBe(true);
    expect(editor.state.doc.textContent).toBe('xあい');
  });

  it('ignores composer shortcuts while a key event is composing', async () => {
    const editor = await openEditor('<p>docs here</p>');
    act(() => { editor.commands.setTextSelection({ from: 1, to: 5 }); });

    fireEvent.keyDown(editor.view.dom, { key: 'k', ctrlKey: true, isComposing: true });
    expect(screen.queryByRole('dialog', { name: 'insert_link' })).toBeNull();

    fireEvent.keyDown(editor.view.dom, { key: 'k', ctrlKey: true, keyCode: 229 });
    expect(screen.queryByRole('dialog', { name: 'insert_link' })).toBeNull();
  });
});
