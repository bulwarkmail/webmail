// Decoded bodies (a crypto plugin's, a winmail.dat's, an attached message's)
// are held raw and sanitized on every render: switching remote content off
// blocks them again at once, with the strict frame CSP.
import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { Email } from '@/lib/jmap/types';
import { useEmailBodyHtml, type DecodedBodies } from '@/hooks/use-email-body-html';
import { addBodyMediaToAttachments } from '@/lib/jmap/body-media-attachments';
import { conversationVisibleAttachments } from '@/components/email/thread-conversation-view';

const email = { id: 'm1', bodyValues: {}, textBody: [], htmlBody: [], preview: '' } as unknown as Email;
const REMOTE = '<p>x</p><img src="https://tracker.example/p.gif">';
const LOADS = /<img[^>]*\ssrc="https:\/\/tracker/;

describe.each<[string, DecodedBodies]>([
  ['plugin body', { pluginHtml: REMOTE }],
  ['winmail.dat body', { tnefHtml: REMOTE }],
  ['attached message', { embeddedHtml: REMOTE }],
])('a %s', (_name, decoded) => {
  it('is blocked again as soon as remote content is switched off', () => {
    const { result, rerender } = renderHook(({ block }) => useEmailBodyHtml({
      email, cidUrls: {}, blockExternal: block, proxyBase: null, decoded, plainView: false, phishing: false,
    }), { initialProps: { block: false } });
    expect(result.current.shown.html).toMatch(LOADS);
    expect(result.current.shown.externalBlocked).toBe(false);

    rerender({ block: true });
    expect(result.current.shown.html).not.toMatch(LOADS);
    expect(result.current.shown.externalBlocked).toBe(true);
    expect(result.current.shown.blockedContent).toBe(true);
  });
});

describe('an attached message under its own decision', () => {
  it('stays blocked while the message itself may load remote content', () => {
    const { result } = renderHook(() => useEmailBodyHtml({
      email, cidUrls: {}, blockExternal: false, decodedBlockExternal: true, proxyBase: null,
      decoded: { embeddedHtml: REMOTE }, plainView: false, phishing: false,
    }));
    expect(result.current.shown.html).not.toMatch(LOADS);
    expect(result.current.shown.externalBlocked).toBe(true);
  });
});

// RFC 8621 section 4.1.4: every part to be shown is in the body lists, in order.
describe('a message with several body parts', () => {
  const part = (partId: string, type: string, extra = {}) => ({ partId, blobId: `blob-${partId}`, size: 100, type, ...extra });
  const photo = part('2', 'image/png', { disposition: 'inline', name: 'photo.png' });
  const received = (parts: ReturnType<typeof part>[], values: Record<string, string>, extra: object = {}) => addBodyMediaToAttachments({
    id: 'm1', preview: 'Before', textBody: parts, htmlBody: [...parts], attachments: [],
    bodyValues: Object.fromEntries(Object.entries(values).map(([id, value]) => [id, { value }])), ...extra,
  } as unknown as Email);
  const show = (message: Email, plainView = false) => renderHook(() => {
    const cid = message.attachments?.find((att) => att.type.startsWith('image/'))?.cid;
    return useEmailBodyHtml({
      email: message, cidUrls: cid ? { [cid]: 'blob:app/photo' } : {}, blockExternal: true, proxyBase: null, plainView, phishing: false,
    });
  }).result.current;
  const textOf = (html: string) => new DOMParser().parseFromString(html, 'text/html').body.textContent!;

  it('shows text, picture and text as Apple Mail writes them, and lists the picture as a file', () => {
    const message = received([part('1', 'text/plain'), photo, part('3', 'text/plain')], { 1: 'Before <1>\nsecond line', 3: 'After' });
    const { shown } = show(message);
    expect(shown.isHtml).toBe(true);
    expect(shown.html).toMatch(/Before &lt;1&gt;<br>second line[\s\S]*<img[^>]*src="blob:app\/photo"[\s\S]*After/);
    expect(conversationVisibleAttachments(message, true, false).map((att) => att.name)).toEqual(['photo.png']);

    const plain = show(message, true).shown;
    expect(plain.isHtml).toBe(false);
    expect(plain.html).toContain('Before &lt;1&gt;\nsecond line\nAfter');
    expect(conversationVisibleAttachments(message, true, true).map((att) => att.name)).toEqual(['photo.png']);
  });

  it('shows HTML, picture and HTML in order', () => {
    const { shown } = show(received([part('1', 'text/html'), photo, part('3', 'text/html')],
      { 1: '<html><body>Hello <b>you</b></body></html>', 3: '<html><body><p>Bye</p></body></html>' }));
    expect(shown.html).toMatch(/<b>you<\/b>[\s\S]*blob:app\/photo[\s\S]*<p>Bye<\/p>/);
  });

  it("shows the plain-text footer a mailing list adds to an HTML message", () => {
    const { shown } = show(received([part('1', 'text/html'), part('2', 'text/plain')],
      { 1: '<p>Hello <b>list</b></p>', 2: '____\nUnsubscribe: https://list.example/x' }));
    expect(textOf(shown.html)).toContain('Hello list____Unsubscribe: https://list.example/x');
  });

  it('joins parts of plain text as plain text', () => {
    const { shown } = show(received([part('1', 'text/plain'), part('2', 'text/plain')], { 1: 'Hello', 2: '-- list footer' }));
    expect(shown).toMatchObject({ isHtml: false, html: 'Hello\n-- list footer' });
  });

  it.each([
    '<p>one<style>p{color:red}', '<p>one<style>p{color:red}</style', '<p>one<script>var a = "', '<p>one<script><!--<script>',
    '<p>one<!-- open', '<p>one<plaintext>', '<p>one<template><plaintext>', '<p>one<textarea>', '<p>one<title>', '<p>one<a href="x', '<table><tr><td>one',
    '<p>one<select><option>', '<p>one<svg><style>', '<p>one<iframe>', '<p>one<noscript>', '</div></body></html><p>one', '<frameset><frame>',
  ])('keeps the next part whole after %s', (open) => {
    const { shown } = show(received([part('1', 'text/html'), part('2', 'text/html')], { 1: open, 2: '<p id="next">two</p>' }));
    const doc = new DOMParser().parseFromString(shown.html, 'text/html');
    const next = Array.from(doc.querySelectorAll('p')).find((el) => el.textContent === 'two');
    // In a place of its own next to the first part, not inside anything it opened.
    expect(next?.parentElement?.parentElement).toBe(doc.body);
  });

  it('keeps text outside a signature apart, and lists it', () => {
    const signedText = part('2', 'text/plain');
    const footer = part('4', 'text/plain');
    const message = received([signedText, footer], { 2: 'Signed words', 4: 'Added later' }, {
      bodyStructure: { type: 'multipart/mixed', subParts: [
        { type: 'multipart/signed', subParts: [signedText, part('3', 'application/pgp-signature')] }, footer,
      ] },
    });
    expect(show(message).shown.html).toBe('Signed words');
    expect(message.attachments?.map((att) => att.partId)).toEqual(['4']);
  });

  it('does not take text for a reference to a picture', () => {
    const { shown } = show(received([part('1', 'text/plain'), photo], { 1: 'see cid:body-part-2 and cid:other' }));
    expect(textOf(shown.html)).toContain('see cid:body-part-2 and cid:other');
  });
});
