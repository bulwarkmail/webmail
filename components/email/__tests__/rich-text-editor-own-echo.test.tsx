import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import React from 'react';
import type { Editor } from '@tiptap/core';

import { RichTextEditor } from '../rich-text-editor';

// The composer hands the editor's own output back as `content`, and the
// editor syncs `content` in an effect. React does not promise that effect runs
// before the next keystroke: in Safari typing reaches the editor outside any
// event, so React renders it at default priority and runs effects in a later
// task. A key typed in between left the effect holding the editor's previous
// output; it took that for an outside change, put the previous text back and
// dropped the caret into the next line.

async function openEditor(content = '<p>Hallo</p><p>-- </p><p>Robin</p>') {
  let editor: Editor | null = null;
  const emitted: string[] = [];
  const element = (content: string) => (
    <RichTextEditor
      content={content}
      onChange={(html) => { emitted.push(html); }}
      onEditorReady={(ed) => { editor = ed as unknown as Editor; }}
    />
  );
  const view = render(element(content));
  await waitFor(() => expect(editor).not.toBeNull());
  const ed = editor as unknown as Editor;
  act(() => { ed.commands.setTextSelection(6); });
  return { editor: ed, emitted, setContent: (content: string) => view.rerender(element(content)) };
}

const type = (editor: Editor, text: string) => act(() => { editor.view.dispatch(editor.state.tr.insertText(text)); });

describe('the editor getting its own output back late', () => {
  it('keeps what was typed since and the caret where it was', async () => {
    const { editor, emitted, setContent } = await openEditor();
    type(editor, ' A');
    type(editor, 'B');
    const caret = editor.state.selection.from;

    // The render for " A" commits after "B" is already in the editor.
    setContent(emitted[0]);

    expect(editor.state.doc.child(0).textContent).toBe('Hallo AB');
    expect(editor.state.selection.from).toBe(caret);

    // Then the render for "B" catches up.
    setContent(emitted[1]);

    expect(editor.state.doc.child(0).textContent).toBe('Hallo AB');
    expect(editor.state.selection.from).toBe(caret);
  });

  it('still takes content that comes from outside', async () => {
    const { editor, emitted, setContent } = await openEditor();
    type(editor, ' A');

    setContent(emitted[0]);
    setContent('<p>Vorlage</p><p>-- </p><p>Robin</p>');

    expect(editor.state.doc.child(0).textContent).toBe('Vorlage');
  });

  // Past the end of its line the caret has no text to go to in a signature
  // held as one block, so it went to the start of the message.
  it('keeps the caret above a signature held as one block', async () => {
    const { editor, emitted, setContent } = await openEditor('<p>Hallo</p><div data-signature-block-node><p>Robin</p></div>');
    type(editor, ' A');
    type(editor, 'B');
    const caret = editor.state.selection.from;

    setContent(emitted[0]);
    setContent(emitted[1]);
    type(editor, 'C');

    expect(editor.state.doc.child(0).textContent).toBe('Hallo ABC');
    expect(editor.state.selection.from).toBe(caret + 1);
  });

  it('takes an earlier output again once content from outside replaced it', async () => {
    const { editor, emitted, setContent } = await openEditor();
    type(editor, ' A');

    setContent('<p>Vorlage</p><p>-- </p><p>Robin</p>');
    setContent(emitted[0]);

    expect(editor.state.doc.child(0).textContent).toBe('Hallo A');
  });
});
