// Decoded bodies (a crypto plugin's, a winmail.dat's, an attached message's)
// are held raw and sanitized on every render: switching remote content off
// blocks them again at once, with the strict frame CSP.
import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { Email } from '@/lib/jmap/types';
import { useEmailBodyHtml, type DecodedBodies } from '@/hooks/use-email-body-html';
import { setupQuoteCollapse } from '@/lib/quote-collapse';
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
    expect(shown.html).toMatch(/Before &lt;1&gt;\nsecond line[\s\S]*<img[^>]*src="blob:app\/photo"[\s\S]*After/);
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
    expect(textOf(shown.html)).toContain('Hello list____\nUnsubscribe: https://list.example/x');
  });

  it('joins parts of plain text as plain text', () => {
    const { shown } = show(received([part('1', 'text/plain'), part('2', 'text/plain')], { 1: 'Hello', 2: '-- list footer' }));
    expect(shown).toMatchObject({ isHtml: false, html: 'Hello\n-- list footer' });
  });

  it.each([
    '<p>one<style>p{color:red}', '<p>one<style>p{color:red}</style', '<p>one<script>var a = "', '<p>one<script><!--<script>',
    '<p>one<!-- open', '<p>one<plaintext>', '<p>one<template><plaintext>', '<p>one<textarea>', '<p>one<title>', '<p>one<a href="x', '<table><tr><td>one',
    '<p>one<select><option>', '<p>one<svg><style>', '<p>one<iframe>', '<p>one<noscript>', '</div></body></html><p>one', '<frameset><frame>',
    '<p>one<plaintext><!--', '<p>one<plaintext></div><script>',
    '<p>one</p><math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1&gt;">',
    '<p>one<svg></p><style><a id="</style><img src=1><!--">',
  ])('keeps the next part whole after %s', (open) => {
    const { shown } = show(received([part('1', 'text/html'), part('2', 'text/html')], { 1: open, 2: '<p id="next">two</p>' }));
    const doc = new DOMParser().parseFromString(shown.html, 'text/html');
    const next = Array.from(doc.querySelectorAll('p')).find((el) => el.textContent === 'two');
    // Next to the first part, not inside anything it opened.
    expect(next?.parentElement).toBe(doc.body);
  });

  describe('with a quote in one of them', () => {
    const folded = (message: Email) => {
      const doc = new DOMParser().parseFromString(show(message).shown.html, 'text/html');
      const found = setupQuoteCollapse(doc, { show: 'show', hide: 'hide' });
      return {
        found,
        open: doc.querySelector<HTMLInputElement>('[data-quote-toggle] input')?.checked,
        hidden: Array.from(doc.querySelectorAll('[data-quote-collapsed]'), (el) => el.textContent).join('|'),
      };
    };
    const footer = part('9', 'text/plain');

    it.each([
      ['a quote', '<p>My reply</p><div class="gmail_quote">On Monday Bob wrote: <blockquote>Old words</blockquote></div>'],
      ['an Outlook header', '<p>My reply</p><div style="border-top:solid #E1E1E1 1.0pt">From: Bob</div><p>Old words</p>'],
    ])('folds %s in HTML and leaves the list footer after it', (_what, html) => {
      const { found, open, hidden } = folded(received([part('1', 'text/html'), footer], { 1: html, 9: 'List footer' }));
      expect({ found, open }).toEqual({ found: true, open: false });
      expect(hidden).toContain('Old words');
      expect(hidden).not.toContain('List footer');
    });

    it('folds the quote of a plain-text part when a photo follows', () => {
      const { found, open, hidden } = folded(received([part('1', 'text/plain'), photo], { 1: 'My reply\n\nBob wrote:\n> Old words\n> more\n' }));
      expect({ found, open }).toEqual({ found: true, open: false });
      expect(hidden).toBe('> Old words\n> more');
    });

    it('folds the quote of plain text when a list footer follows', () => {
      const { html } = show(received([part('1', 'text/plain'), footer], { 1: 'My reply\n\nBob wrote:\n> Old words\n', 9: 'List footer' })).shown;
      expect(html).toMatch(/My reply[\s\S]*<details>[\s\S]*Old words[\s\S]*<\/details>[\s\S]*List footer$/);
    });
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

  it('shows the signed text where an unsigned line stands before it, and lists the line once', () => {
    const banner = part('1', 'text/plain');
    const signedText = part('2', 'text/plain');
    const signedHtml = part('3', 'text/html');
    const message = received([], { 1: 'External sender', 2: 'Signed words', 3: '<p>Signed <b>words</b></p>' }, {
      textBody: [banner, signedText], htmlBody: [banner, signedHtml],
      bodyStructure: { type: 'multipart/mixed', subParts: [banner, { type: 'multipart/signed', subParts: [
        { type: 'multipart/alternative', subParts: [signedText, signedHtml] }, part('4', 'application/pgp-signature'),
      ] }] },
    });
    expect(show(message).shown.html).toBe('<p>Signed <b>words</b></p>');
    expect(message.attachments?.map((att) => att.partId)).toEqual(['1']);
  });

  it('lists HTML left out of the body once, not its plain-text alternative as well', () => {
    const signedText = part('1', 'text/plain');
    const [text, html] = [part('3', 'text/plain'), part('4', 'text/html')];
    const message = received([], { 1: 'Signed words', 3: 'Added', 4: '<p>Added</p>' }, {
      textBody: [signedText, text], htmlBody: [signedText, html],
      bodyStructure: { type: 'multipart/mixed', subParts: [
        { type: 'multipart/signed', subParts: [signedText, part('2', 'application/pgp-signature')] },
        { type: 'multipart/alternative', subParts: [text, html] },
      ] },
    });
    expect(message.attachments?.map((att) => att.partId)).toEqual(['4']);
  });

  it('leaves the HTML part and its style sheet as they are, right in the body', () => {
    const html = '<style>body{background:#eee}body>table{margin:0}</style><table><tbody><tr><td>one</td></tr></tbody></table>';
    const alone = show(received([part('1', 'text/html')], { 1: html })).shown.html;
    const { html: joined } = show(received([part('1', 'text/html'), part('2', 'text/plain')], { 1: html, 2: 'footer' })).shown;
    expect(joined.startsWith(alone)).toBe(true);
  });

  it("does not take a mark of the sender's own for the app's", () => {
    for (const parts of [[part('1', 'text/html')], [part('1', 'text/html'), part('2', 'text/plain')]]) {
      const { html } = show(received(parts, { 1: '<p>a</p><div data-body-part="" data-body-quote="end">b</div>', 2: 'footer' })).shown;
      expect(new DOMParser().parseFromString(html, 'text/html').querySelector('[data-body-quote], div[data-body-part]')).toBeNull();
    }
  });

  it('reads each part by itself as plain text: the quote before a footer folds, and lines stay lines', () => {
    const { html } = show(received([part('1', 'text/html'), part('2', 'text/plain'), part('3', 'text/plain')],
      { 1: '<p>Hello</p>', 2: 'Bob wrote:\n> old', 3: 'List\nfooter' }), true).shown;
    expect(html).toMatch(/^Hello\nBob wrote:\n<details>[\s\S]*old<\/details>\nList\nfooter$/);
  });

  it('does not take text for a reference to a picture', () => {
    const { shown } = show(received([part('1', 'text/plain'), photo], { 1: 'see cid:body-part-2 and cid:other' }));
    expect(textOf(shown.html)).toContain('see cid:body-part-2 and cid:other');
  });
});
