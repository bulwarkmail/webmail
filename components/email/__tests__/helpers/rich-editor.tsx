import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { expect } from 'vitest';
import type { Editor } from '@tiptap/core';
import { RichTextEditor } from '../../rich-text-editor';

/** Draws the composer's editor with this content and hands back the TipTap editor in it. */
export async function openEditor(content = '<p></p>') {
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
