import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import type { Editor as ReactEditor } from '@tiptap/react';

import { QuotedHtml, serializeEditorContent } from '../quoted-html';
import { SignatureBlock } from '../signature-block';
import { SIGNATURE_BLOCK_MARKER } from '../signature-markers';

// A re-opened draft hands its stored HTML to the editor as is, and the quote
// and signature islands copy their inner HTML verbatim into the app document.
// A draft written by another client, or by another member of a shared
// mailbox, could carry event handlers that then ran in the webmail origin.

const PAYLOAD = '<img src="x" onerror="window.__xss = 1"><a href="javascript:alert(1)">l</a><script>window.__xss = 2</script><p>Quoted original</p>';

function mount(html: string): Editor {
  return new Editor({ extensions: [Document, Paragraph, Text, QuotedHtml, SignatureBlock], content: html });
}

function islandHtml(editor: Editor, selector: string): string {
  const host = editor.view.dom.querySelector(selector) as HTMLElement;
  return host.shadowRoot!.innerHTML;
}

function expectInert(html: string) {
  expect(html).not.toMatch(/onerror/i);
  expect(html).not.toMatch(/javascript:/i);
  expect(html).not.toMatch(/<script/i);
}

let editor: Editor | null = null;
afterEach(() => {
  editor?.destroy();
  editor = null;
});

describe('composer islands sanitize what they parse', () => {
  it('strips script vectors from a quoted original in a re-opened draft', () => {
    editor = mount(`<p>Hi</p><div data-quoted-html>${PAYLOAD}</div>`);
    const rendered = islandHtml(editor, '.quoted-html-island');
    expectInert(rendered);
    expect(rendered).toContain('Quoted original');
    expectInert(serializeEditorContent(editor as unknown as ReactEditor));
  });

  it('strips script vectors from a signature in a re-opened draft', () => {
    editor = mount(`<p>Hi</p><div ${SIGNATURE_BLOCK_MARKER}>${PAYLOAD}</div>`);
    const rendered = islandHtml(editor, `[${SIGNATURE_BLOCK_MARKER}]`);
    expectInert(rendered);
    expect(rendered).toContain('Quoted original');
    expectInert(serializeEditorContent(editor as unknown as ReactEditor));
  });

  it('keeps the composer markers the islands depend on', () => {
    editor = mount('<div data-quoted-html><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" data-cid="logo@x"></div>'
      + `<div ${SIGNATURE_BLOCK_MARKER}><div data-signature-block="start"></div>Jane<div data-signature-block="end"></div></div>`);
    const out = serializeEditorContent(editor as unknown as ReactEditor);
    expect(out).toContain('data-cid="logo@x"');
    expect(out).toContain('data-signature-block="start"');
    expect(out).toContain('data-signature-block="end"');
  });

  it('keeps what they position inside their own boxes, and out of the message', () => {
    editor = mount(`<div data-quoted-html><p>Q</p></div><div ${SIGNATURE_BLOCK_MARKER}><p>S</p></div>`);
    for (const selector of ['.quoted-html-island', '.signature-block-island']) {
      const { style } = editor.view.dom.querySelector(selector) as HTMLElement;
      expect([style.position, style.overflow, style.contain], selector).toEqual(['relative', 'hidden', 'paint']);
    }
    expect(serializeEditorContent(editor as unknown as ReactEditor)).not.toMatch(/contain:|overflow/);
  });

  it('asks the webmail itself for nothing', () => {
    const { origin } = window.location;
    const body = `<img src="/api/a"><img src="${origin}/api/b"><img src="/webmail/%61pi/c"><p style="background:url(../api/d)">Text</p>`;
    editor = mount(`<div data-quoted-html>${body}</div><div ${SIGNATURE_BLOCK_MARKER}>${body}</div>`);
    for (const selector of ['.quoted-html-island', '.signature-block-island']) {
      expect(islandHtml(editor, selector), selector).not.toMatch(/api\/[a-d]|%61pi/);
      expect(islandHtml(editor, selector), selector).toContain('Text');
    }
  });

  it('keeps a signature\'s logo on the webmail\'s own host, and every picture from elsewhere', () => {
    const { origin } = window.location;
    editor = mount(`<div ${SIGNATURE_BLOCK_MARKER}><img src="${origin}/files/logo.png"><img src="https://cdn.example/b.png"></div>`
      + '<div data-quoted-html><img src="https://cdn.example/a.png"><img src="cid:logo"></div>');
    const out = serializeEditorContent(editor as unknown as ReactEditor);
    expect(out).toContain(`${origin}/files/logo.png`);
    for (const address of ['https://cdn.example/a.png', 'https://cdn.example/b.png', 'cid:logo']) expect(out).toContain(address);
  });
});
