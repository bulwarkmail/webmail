import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Editor } from '@tiptap/core';
import { RichTextEditor } from '../rich-text-editor';
import { serializeEditorContent } from '../quoted-html';
import React from 'react';

async function setup(content: string) {
  let editor: Editor | null = null;
  render(
    <RichTextEditor
      content={content}
      onChange={() => {}}
      onEditorReady={(ed) => { editor = ed as unknown as Editor; }}
    />
  );
  await waitFor(() => expect(editor).not.toBeNull());
  return editor as unknown as Editor;
}

const serialize = (editor: Editor) => serializeEditorContent(editor).replace(/ dir="auto"/g, '');

describe('RichTextEditor layout of a loaded message', () => {
  it('keeps an <h3> and its style instead of turning it into a paragraph', async () => {
    const editor = await setup('<h3 style="border-bottom:1px solid #ddd">Sales</h3><p>text</p>');

    const html = serialize(editor);
    expect(html).toMatch(/^<h3 style="border-bottom: 1px solid (#ddd|rgb\(221, 221, 221\));">Sales<\/h3>/);
  });

  it('keeps the levels down to <h6>', async () => {
    const editor = await setup('<h4>four</h4><h5>five</h5><h6>six</h6>');

    expect(serialize(editor)).toMatch(/^<h4>four<\/h4><h5>five<\/h5><h6>six<\/h6>/);
  });

  it('keeps the style of lists and list items', async () => {
    const editor = await setup('<ul style="padding-left:20px"><li style="margin:0 0 6px"><p>one</p></li></ul>');

    const html = serialize(editor);
    expect(html).toContain('<ul style="padding-left: 20px;">');
    expect(html).toContain('<li style="margin: 0px 0px 6px;">');
  });

  it('round-trips when the draft is opened again', async () => {
    const editor = await setup('<h3 style="color:#464e6e">Sales</h3><ul style="padding-left:20px"><li style="margin:0 0 6px"><p>one</p></li></ul>');
    const saved = serialize(editor);

    act(() => { editor.commands.setContent(saved, { emitUpdate: false }); });

    expect(serialize(editor)).toBe(saved);
  });
});

describe('RichTextEditor headings typed in the composer', () => {
  it('still turns "## " into an <h2>', async () => {
    const editor = await setup('<p>##</p>');

    act(() => {
      editor.commands.focus('end');
      const { from } = editor.state.selection;
      editor.view.someProp('handleTextInput', (f) => f(editor.view, from, from, ' ', () => editor.state.tr.insertText(' ', from, from)));
    });

    expect(editor.getJSON().content?.[0]).toMatchObject({ type: 'heading', attrs: { level: 2 } });
  });

  it('does not make an <h3> from "### "', async () => {
    const editor = await setup('<p>###</p>');

    act(() => {
      editor.commands.focus('end');
      const { from } = editor.state.selection;
      editor.view.someProp('handleTextInput', (f) => f(editor.view, from, from, ' ', () => editor.state.tr.insertText(' ', from, from)));
    });

    expect(editor.getJSON().content?.[0]?.type).toBe('paragraph');
  });

  it('offers no shortcut for <h3>', async () => {
    const editor = await setup('<p>x</p>');
    const shortcuts = editor.extensionManager.extensions
      .find((e) => e.name === 'heading')!;
    expect(shortcuts.options.levels).toEqual([1, 2, 3, 4, 5, 6]);
    const keys = Object.keys((shortcuts.config.addKeyboardShortcuts as () => Record<string, unknown>).call({ editor, options: shortcuts.options }));
    expect(keys).toEqual(['Mod-Alt-1', 'Mod-Alt-2']);
  });
});
