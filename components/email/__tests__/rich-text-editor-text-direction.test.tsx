import { act, render, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { Editor } from '@tiptap/core';

import { RichTextEditor } from '../rich-text-editor';

// Tiptap has a textDirection extension of its own, under the name of the
// composer's: with both, it warned "Duplicate extension names found:
// ['textDirection']" on every composer open. The composer's stays, and sets
// the direction per block.

async function setup() {
  let editor: Editor | null = null;
  render(<RichTextEditor content="<p>one</p>" onChange={() => {}} onEditorReady={(ed) => { editor = ed as unknown as Editor; }} />);
  await waitFor(() => expect(editor).not.toBeNull());
  return editor as unknown as Editor;
}

describe('the composer\'s text direction', () => {
  it('is registered once, with no duplicate warning', async () => {
    const warn = vi.spyOn(console, 'warn');
    const editor = await setup();
    const names = editor.extensionManager.extensions.map((extension) => extension.name);
    expect(names.filter((name) => name === 'textDirection')).toHaveLength(1);
    expect(warn.mock.calls.flat().join(' ')).not.toContain('Duplicate extension names');
    warn.mockRestore();
  });

  it('sets a block right to left and back', async () => {
    const editor = await setup();
    expect(typeof editor.commands.setTextDirection).toBe('function');
    act(() => { editor.chain().focus().setTextDirection('rtl').run(); });
    expect(editor.getHTML()).toMatch(/<p dir="rtl"[^>]*>one<\/p>/);
    act(() => { editor.chain().focus().unsetTextDirection().run(); });
    expect(editor.getHTML()).toMatch(/<p dir="auto"[^>]*>one<\/p>/);
  });
});
