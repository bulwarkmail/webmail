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

describe('a loaded message', () => {

  const serialize = (editor: Editor) => serializeEditorContent(editor).replace(/ dir="auto"/g, '');
  const margins = (html: string) => Array.from(html.matchAll(/margin: ?([^;"]+)/g)).map((m) => m[1].trim());

  describe('RichTextEditor spacing of a loaded message (#1416)', () => {
    it('sends a draft written by another client with the spacing it came with', async () => {
      const editor = await setup('<p>one</p><p>two</p>');

      expect(margins(serialize(editor))).toEqual(['1em 0px', '1em 0px']);
    });

    it('shows that spacing in the editor, so what is proofread is what is sent', async () => {
      const editor = await setup('<p>one</p>');

      expect(margins(editor.getHTML())).toEqual(['1em 0px']);
    });

    it('keeps a paragraph that states a spacing of its own', async () => {
      const editor = await setup('<p style="margin:24px 0">wide</p>');

      expect(margins(serialize(editor))).toEqual(['24px 0px']);
    });

    it('leaves the empty paragraph a new message starts with to the composer', async () => {
      const editor = await setup('<p></p>');

      expect(serialize(editor)).toBe('<p style="margin:4px 0;"></p>');
    });

    it('does not stack a margin when the draft is opened again', async () => {
      const editor = await setup('<p>one</p><p>two</p>');
      const saved = serialize(editor);

      act(() => { editor.commands.setContent(saved, { emitUpdate: false }); });

      expect(serialize(editor)).toBe(saved);
    });

    it('leaves the reply attribution line to the composer (#1405)', async () => {
      const editor = await setup('<p></p><p data-reply-quote-start="true">On Monday, Anna wrote:</p><blockquote><p>hi</p></blockquote>');

      const attribution = serialize(editor).match(/<p[^>]*data-reply-quote-start[^>]*>/)![0];
      expect(margins(attribution)).toEqual(['4px 0']);
    });

    it('leaves the forward header to the composer', async () => {
      const editor = await setup('<p></p><p data-forward-header="true">---------- Forwarded message ----------<br>From: Anna</p><div data-quoted-html=""><p>hi</p></div>');

      const header = serialize(editor).match(/<p[^>]*data-forward-header[^>]*>/)![0];
      expect(margins(header)).toEqual(['4px 0']);
    });

    it('leaves the quoted original and an embedded signature alone', async () => {
      const editor = await setup(
        '<p>reply</p>'
        + '<div data-signature-block-node=""><p>Alice</p></div>'
        + '<div data-quoted-html=""><p>quoted</p></div>',
      );

      const html = serialize(editor);

      expect(html).toContain('<p>quoted</p>');
      expect(html).toContain('<p>Alice</p>');
    });

  });
});

describe('lines written in the composer', () => {

  // Lines written in the composer: start from the empty paragraph a new message
  // is scaffolded with and type into it. A paragraph loaded from somewhere else
  // keeps the spacing it came with instead (rich-text-editor-loaded-spacing).
  async function compose(...lines: string[]) {
    const editor = await setup('<p></p>');
    act(() => {
      lines.forEach((line, index) => {
        if (index > 0) editor.commands.splitBlock();
        editor.commands.insertContent(line);
      });
    });
    return editor;
  }

  const serialize = (editor: Editor) => serializeEditorContent(editor).replace(/ dir="auto"/g, '');

  describe('RichTextEditor paragraph spacing (#1340)', () => {
    it('sends each line with the 4px margin the composer shows, not the 1em default', async () => {
      const editor = await compose('one', 'two');

      expect(serialize(editor)).toBe('<p style="margin:4px 0;">one</p><p style="margin:4px 0;">two</p>');
    });

    it('keeps the alignment next to the margin', async () => {
      const editor = await compose('mid');
      act(() => { editor.commands.setTextAlign('center'); });

      expect(serialize(editor)).toContain('margin:4px 0;');
      expect(serialize(editor)).toContain('text-align: center');
    });

    it('spaces paragraphs in lists too', async () => {
      const editor = await compose('a');
      act(() => { editor.commands.toggleBulletList(); });

      expect(serialize(editor)).toContain('<li><p style="margin:4px 0;">a</p></li>');
    });

    it('sends no margin inside a table, as the composer shows none there', async () => {
      const editor = await setup('<table><tbody><tr><td><p>cell</p></td></tr></tbody></table>');

      expect(serialize(editor)).toContain('<p style="margin:0;">cell</p>');
    });

    it('does not stack margins when a saved draft is opened again', async () => {
      const editor = await compose('one', 'two');
      act(() => { editor.commands.setTextAlign('right'); });
      const saved = serialize(editor);

      act(() => { editor.commands.setContent(saved, { emitUpdate: false }); });

      expect(serialize(editor)).toBe(saved);
    });

  });
});

describe('empty lines', () => {

  // The composer marks every block dir="auto" and inlines the paragraph margin -
  // its own (#1340) or the one a loaded message brought along (#1416); neither is
  // what these tests are about.
  const serialize = (editor: Editor) => serializeEditorContent(editor)
    .replace(/ dir="auto"/g, '')
    .replace(/ style="margin: ?\d+(?:px)? 0(?:px)?;"/g, '')
    .replace(/ style="margin: ?1em 0(?:px)?;"/g, '');

  // Re-open what was saved, the way a draft or a signature swap does.
  function reload(editor: Editor, html: string) {
    act(() => { editor.commands.setContent(html, { emitUpdate: false }); });
  }

  describe('RichTextEditor empty lines (#1015)', () => {
    it('sends an empty line as a paragraph with a line break, so it keeps its height', async () => {
      const editor = await setup('<p>one</p><p></p><p></p><p>two</p>');

      expect(serialize(editor)).toBe('<p>one</p><p><br></p><p><br></p><p>two</p>');
    });

    it('does not add a line when the saved body is opened again', async () => {
      const editor = await setup('<p>one</p><p></p><p>two</p>');
      const saved = serialize(editor);

      reload(editor, saved);

      expect(editor.state.doc.child(1).type.name).toBe('paragraph');
      expect(editor.state.doc.child(1).childCount).toBe(0);
      expect(serialize(editor)).toBe(saved);
      reload(editor, serializeEditorContent(editor));
      expect(serialize(editor)).toBe(saved);
    });

    it('keeps a line break at the end of a line visible and stable', async () => {
      const editor = await setup('<p>one</p>');
      act(() => {
        editor.commands.setContent({
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'one' }, { type: 'hardBreak' }] }],
        }, { emitUpdate: false });
      });
      const saved = serialize(editor);
      expect(saved).toBe('<p>one<br><br></p>');

      reload(editor, saved);

      expect(editor.getJSON().content?.[0].content).toEqual([{ type: 'text', text: 'one' }, { type: 'hardBreak' }]);
      expect(serialize(editor)).toBe(saved);
    });

    it('leaves line breaks inside a line alone', async () => {
      const editor = await setup('<p>one<br>two</p>');

      expect(serialize(editor)).toBe('<p>one<br>two</p>');
    });

    it('does not touch the quoted original or the signature markers', async () => {
      const quoted = '<p>quoted</p><p></p><p>more</p>';
      const editor = await setup(
        '<p>reply</p><p></p>'
        + '<p data-signature-block="start"></p><p>Alice</p><p data-signature-block="end"></p>'
        + `<div data-quoted-html="">${quoted}</div>`,
      );

      const html = serialize(editor);

      expect(html).toBe(
        '<p>reply</p><p><br></p>'
        + '<p data-signature-block="start"></p><p>Alice</p><p data-signature-block="end"></p>'
        // The editor's own empty paragraph after the quote adds no line.
        + `<div data-quoted-html style="border-left:2px solid #c5c5c5;padding-left:12px;margin-top:8px;">${quoted}</div><p></p>`,
      );
    });

    it('adds no blank lines at the end of the message', async () => {
      const editor = await setup('<p>one</p><p></p><p>two</p><p></p><p></p>');

      expect(serialize(editor)).toBe('<p>one</p><p><br></p><p>two</p><p></p><p></p>');
    });
  });
});
