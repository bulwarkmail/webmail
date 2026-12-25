import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import React from 'react';
import type { Editor } from '@tiptap/core';

import { RichTextEditor, withLinkScheme } from '../rich-text-editor';

// Insert link asks in the app's own dialog (R4), not window.prompt("URL"),
// and a link already there can be removed from it.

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

describe('Insert link', () => {
  it('asks for the address in a dialog and links the selection', async () => {
    const prompt = vi.spyOn(window, 'prompt');
    const editor = await setup('<p>docs here</p>');
    act(() => { editor.commands.setTextSelection({ from: 1, to: 5 }); });

    fireEvent.click(screen.getByTitle('link'));
    expect(prompt).not.toHaveBeenCalled();
    screen.getByRole('dialog', { name: 'insert_link' });
    expect(screen.getByRole('textbox', { name: 'link_text' })).toHaveValue('docs');
    fireEvent.change(screen.getByRole('textbox', { name: 'link' }), { target: { value: 'example.com/docs' } });
    fireEvent.click(screen.getByRole('button', { name: 'save' }));

    expect(editor.getHTML()).toContain('<a target="_blank" rel="noopener noreferrer nofollow" href="https://example.com/docs">docs</a> here');
  });

  // compose-p2-7: with nothing selected Save used to add nothing.
  it('inserts the text as a link when nothing is selected', async () => {
    const editor = await setup('<p>See it</p>');
    act(() => { editor.commands.setTextSelection(4); });

    fireEvent.click(screen.getByTitle('link'));
    expect(screen.getByRole('textbox', { name: 'link_text' })).toHaveValue('');
    fireEvent.change(screen.getByRole('textbox', { name: 'link_text' }), { target: { value: 'our docs' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'link' }), { target: { value: 'example.com/docs' } });
    fireEvent.click(screen.getByRole('button', { name: 'save' }));

    expect(editor.getHTML()).toMatch(/See<a [^>]*href="https:\/\/example\.com\/docs"[^>]*>our docs<\/a> it/);
  });

  it('shows the address as the link when the text is left empty', async () => {
    const editor = await setup('<p>See it</p>');
    act(() => { editor.commands.setTextSelection(4); });

    fireEvent.click(screen.getByTitle('link'));
    fireEvent.change(screen.getByRole('textbox', { name: 'link' }), { target: { value: 'https://example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'save' }));

    expect(editor.getHTML()).toMatch(/See<a [^>]*href="https:\/\/example\.com"[^>]*>https:\/\/example\.com<\/a> it/);
  });

  it('edits the text of a link the caret is in', async () => {
    const editor = await setup('<p><a href="https://example.com">docs</a> here</p>');
    act(() => { editor.commands.setTextSelection(2); });

    fireEvent.click(screen.getByTitle('link'));
    expect(screen.getByRole('textbox', { name: 'link_text' })).toHaveValue('docs');
    expect(screen.getByRole('textbox', { name: 'link' })).toHaveValue('https://example.com');
    fireEvent.change(screen.getByRole('textbox', { name: 'link_text' }), { target: { value: 'the docs' } });
    fireEvent.click(screen.getByRole('button', { name: 'save' }));

    expect(editor.getHTML()).toMatch(/<a [^>]*href="https:\/\/example\.com"[^>]*>the docs<\/a> here/);
  });

  it('opens on Ctrl+K in the text, as in Gmail, Outlook and Word', async () => {
    const editor = await setup('<p>docs here</p>');
    act(() => { editor.commands.setTextSelection({ from: 1, to: 5 }); });

    const event = new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true });
    act(() => { editor.view.dom.dispatchEvent(event); });

    expect(event.defaultPrevented).toBe(true);
    expect(screen.getByRole('dialog', { name: 'insert_link' })).toBeInTheDocument();
  });

  it('removes a link from the dialog', async () => {
    const editor = await setup('<p><a href="https://example.com">docs</a> here</p>');
    act(() => { editor.commands.setTextSelection(2); });

    fireEvent.click(screen.getByTitle('link'));
    expect(screen.getByRole('dialog', { name: 'edit_link' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'remove_link' }));

    expect(editor.getHTML()).not.toContain('href=');
  });

  // #1856: a link copied from a file share with spaces in its name.
  it('sends spaces in the address as %20 and keeps encoded ones', async () => {
    const editor = await setup('<p>docs here</p>');
    act(() => { editor.commands.setTextSelection({ from: 1, to: 5 }); });

    fireEvent.click(screen.getByTitle('link'));
    fireEvent.change(screen.getByRole('textbox', { name: 'link' }), {
      target: { value: ' https://example.org/My Document  v2/a%20b.pdf ' },
    });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'save' }));

    expect(editor.getHTML()).toContain('href="https://example.org/My%20Document%20%20v2/a%20b.pdf">docs</a>');
  });

  it('still refuses a tab in the address', async () => {
    const editor = await setup('<p>docs here</p>');
    act(() => { editor.commands.setTextSelection({ from: 1, to: 5 }); });

    fireEvent.click(screen.getByTitle('link'));
    fireEvent.change(screen.getByRole('textbox', { name: 'link' }), { target: { value: 'https://example.org/a\tb' } });
    expect(screen.getByRole('alert')).toHaveTextContent('link_invalid');
    expect(screen.getByRole('button', { name: 'save' })).toBeDisabled();
  });

  // #1989: a Windows path made a link with an empty href, without a word.
  it.each(['R:\\Folder\\Plan.xlsx', '\\\\server\\share\\Folder', 'javascript:alert(1)'])(
    'says %s cannot be a link instead of inserting an empty one',
    async (address) => {
      const editor = await setup('<p>docs here</p>');
      act(() => { editor.commands.setTextSelection({ from: 1, to: 5 }); });

      fireEvent.click(screen.getByTitle('link'));
      fireEvent.change(screen.getByRole('textbox', { name: 'link' }), { target: { value: address } });
      expect(screen.getByRole('alert')).toHaveTextContent('link_unsupported');
      expect(screen.getByRole('button', { name: 'save' })).toBeDisabled();
      fireEvent.submit(screen.getByRole('textbox', { name: 'link' }).closest('form')!);

      screen.getByRole('dialog', { name: 'insert_link' });
      expect(editor.getHTML()).not.toContain('<a');
    },
  );

  it('takes a name with a port for a host, not for a scheme', () => {
    expect(withLinkScheme('example.com:8443/x')).toBe('https://example.com:8443/x');
    expect(withLinkScheme('host1.com:8443')).toBe('https://host1.com:8443');
    expect(withLinkScheme('intranet:8080?a=1')).toBe('https://intranet:8080?a=1');
    expect(withLinkScheme('tel:110')).toBe('tel:110');
    expect(withLinkScheme('sms:12345?body=x')).toBe('sms:12345?body=x');
  });

  it('keeps addresses that name their scheme', () => {
    expect(withLinkScheme('mailto:a@example.org')).toBe('mailto:a@example.org');
    expect(withLinkScheme('http://example.org')).toBe('http://example.org');
    expect(withLinkScheme('example.org')).toBe('https://example.org');
  });
});
