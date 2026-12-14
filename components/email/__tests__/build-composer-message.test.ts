import { describe, expect, it } from 'vitest';
import { buildComposerBody, buildComposerMessage, outgoingParts } from '../build-composer-message';

const image = {
  cid: 'logo@x', blobId: 'blob', name: 'logo.png', type: 'image/png', size: 12, dataUrl: 'data:image/png;base64,QQ==',
};
const input = {
  body: '<p>Hello</p><img data-cid="logo@x" alt="Logo">',
  plainTextMode: false, style: 'font-size:12pt', inlineImages: [image, { ...image, cid: 'unused' }],
  imageAlt: (alt: string) => '[' + alt + ']',
  signature: { textSignature: 'A & B' }, separator: true,
};

describe('building the message', () => {
  it('styles the message, keeps only referenced inline images and signs both parts once', () => {
    const { html, text, inlineAttachments } = buildComposerBody(input);
    expect(html).toBe('<div style="font-size:12pt"><p>Hello</p><img alt="Logo" src="cid:logo@x"></div><br><br>-- <br>A &amp; B');
    expect(text).toBe('Hello\n\n[Logo]\n\n-- \nA & B');
    expect(outgoingParts([], inlineAttachments)).toEqual([
      { cid: 'logo@x', blobId: 'blob', name: 'logo.png', type: 'image/png', size: 12, disposition: 'inline' },
    ]);
  });

  it('sends plain text as typed without an HTML alternative or a second signature', () => {
    const body = 'Hello <Bob>\n\n-- \nA & B';
    expect(buildComposerBody({ ...input, plainTextMode: true, body, signature: null }))
      .toEqual({ text: body, html: undefined, inlineAttachments: [] });
  });

  it('keeps label headers separate from plugin headers and omits empty optional fields', () => {
    const message = buildComposerMessage(
      { to: ['Bob <bob@example.org>'], cc: [], bcc: [] },
      { subject: '[Internal] Hi', headers: { 'X-Plugin': 'p' }, labelHeaders: { 'X-Label': 'internal' } },
      { text: 'Hi' },
      { priority: 'normal', keywords: [], attachments: [], inReplyTo: ['parent'], references: ['root', 'parent'] },
    );
    expect(message).toEqual({
      to: ['Bob <bob@example.org>'], cc: [], bcc: [], subject: '[Internal] Hi', body: 'Hi',
      headers: { 'X-Plugin': 'p' }, labelHeaders: { 'X-Label': 'internal' },
      inReplyTo: ['parent'], references: ['root', 'parent'],
    });
    expect(message).not.toHaveProperty('keywords');
  });
});
