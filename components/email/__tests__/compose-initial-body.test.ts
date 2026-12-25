import { describe, expect, it } from 'vitest';
import { buildInitialBody, withSignatureEmbedded } from '../compose-initial-body';

// review-composer-3 finding 10: a draft another program saved has the
// closing as text, without the markers.
describe('a handed-in body that has the signature without markers', () => {
  const identity = { textSignature: 'Cheers,\nMe' };
  const options = { identity, separator: true, inNewMail: true };

  it('gets no second copy of the closing in rich text', () => {
    const provided = '<p>Hi</p><p>Cheers,<br>Me</p><p>On Mon, Bob wrote:</p><blockquote><p>original</p></blockquote>';
    expect(withSignatureEmbedded(provided, { ...options, plainTextMode: false })).toBe(provided);
  });

  it('gets no second copy of the closing in plain text', () => {
    const provided = 'Hi\n\nCheers,\nMe\n\nOn Mon, Bob wrote:\n> original';
    expect(withSignatureEmbedded(provided, { ...options, plainTextMode: true })).toBe(provided);
  });

  // review-composer-4 finding 3: the mail below is often the user's own.
  it('still gets the signature when only the quoted mail ends with the closing', () => {
    const provided = '<p>Hi</p><p>On Mon, I wrote:</p><blockquote><p>original</p><p>Cheers,<br>Me</p></blockquote>';
    expect(withSignatureEmbedded(provided, { ...options, plainTextMode: false })).toContain('data-signature');
  });

  it('still gets the signature when only the forwarded mail ends with the closing', () => {
    const forwardedSeparator = '---------- Forwarded message ----------';
    const provided = `<p>FYI</p><p>${forwardedSeparator}</p><p>From: me@example.com</p><p>original</p><p>Cheers,<br>Me</p>`;
    expect(withSignatureEmbedded(provided, { ...options, plainTextMode: false, forwardedSeparator })).toContain('data-signature');
    const closed = `<p>FYI</p><p>Cheers,<br>Me</p><p>${forwardedSeparator}</p><p>original</p>`;
    expect(withSignatureEmbedded(closed, { ...options, plainTextMode: false, forwardedSeparator })).toBe(closed);
  });

  // #2130: in plain text the whole body was searched. A draft says whether
  // its end is the composer's signature.
  it('gets the signature in plain text when only the forwarded mail ends with the closing', () => {
    const forwardedSeparator = '---------- Forwarded message ----------';
    const provided = `FYI\n\n${forwardedSeparator}\nFrom: me@example.com\n\noriginal\n\nCheers,\nMe`;
    const told = { ...options, plainTextMode: true, forwardedSeparator };
    expect(withSignatureEmbedded(provided, { ...told, signatureAtEnd: false })).toBe(`${provided}\n\n-- \nCheers,\nMe`);
    // Its own below the forwarded mail, or nothing said: no second copy.
    expect(withSignatureEmbedded(provided, { ...told, signatureAtEnd: true })).toBe(provided);
    expect(withSignatureEmbedded(provided, told)).toBe(provided);
    // In what the user wrote: none added either.
    const closed = `FYI\n\nCheers,\nMe\n\n${forwardedSeparator}\noriginal\n\nCheers,\nMe`;
    expect(withSignatureEmbedded(closed, { ...told, signatureAtEnd: false })).toBe(closed);
  });

  it('still gets the signature when only part of it is there', () => {
    expect(withSignatureEmbedded('<p>Hi</p><p>Cheers,</p>', { ...options, plainTextMode: false })).toContain('data-signature');
    expect(withSignatureEmbedded('Hi\n\nMe', { ...options, plainTextMode: true })).toBe('Hi\n\nMe\n\n-- \nCheers,\nMe');
  });
});

// #2228: a plugin's compose.reply({ text }) went in as one paragraph with
// <br><br> between paragraphs, which the editor then split into doubled
// spacing as soon as the user typed above it.
describe('a reply started from plain text', () => {
  const signature = { identity: null, separator: false, inNewMail: false, aboveQuote: false };
  const body = (draftText: string, plainTextMode = false) => buildInitialBody({
    mode: 'reply', plainTextMode, draftText, replyTo: undefined, quoteHeader: null,
    quoteRemoteAllowed: () => false, signature,
  });

  it('makes a blank line a new paragraph and a single one a line break', () => {
    expect(body('Hello Peter,\n\nFirst point.\nStill the first.\n\nSecond point.')).toBe(
      '<p>Hello Peter,</p><p>First point.<br>Still the first.</p><p>Second point.</p>',
    );
  });

  it('normalizes Windows and lone carriage-return line endings first', () => {
    expect(body('one\r\n\r\ntwo\rthree')).toBe('<p>one</p><p>two<br>three</p>');
  });

  it('escapes the text instead of trusting it as HTML', () => {
    expect(body('<b>bold</b> & "quoted"')).toBe('<p>&lt;b&gt;bold&lt;/b&gt; &amp; &quot;quoted&quot;</p>');
  });

  it('leaves the text as it is in plain-text mode', () => {
    expect(body('one\n\ntwo', true)).toBe('one\n\ntwo');
  });
});

describe('the HTML quote in a fresh composer', () => {
  it.each(['reply', 'replyAll', 'forward'] as const)('keeps app-host resources out of a %s in both remote-content modes', (mode) => {
    const htmlBody = [
      '<img src="/local-image"><img src="c id:/../spaced-image">',
      `<img src="http://${location.hostname}/same-host-image">`,
      '<img srcset="data:image/png;base64,AA 1x, /candidate-image 2x">',
      '<div style="background:url(/local-background)">Original</div>',
      '<img src="cid:picture"><img src="https://images.example/logo">',
      '<a href="https://site.example/page">Page</a>',
    ].join('');
    for (const allowed of [true, false]) {
      const body = buildInitialBody({
        mode, plainTextMode: false, replyTo: { htmlBody },
        quoteHeader: { text: 'From', html: '<p>From</p>' },
        quoteRemoteAllowed: () => allowed,
        signature: { identity: null, separator: false, inNewMail: false, aboveQuote: false },
      });
      for (const resource of ['local-image', 'spaced-image', 'same-host-image', 'candidate-image', 'local-background']) {
        expect(body).not.toContain(resource);
      }
      const doc = new DOMParser().parseFromString(body, 'text/html');
      const quote = doc.querySelector('[data-quoted-html]')!;
      expect(quote.getAttribute('data-quoted-remote')).toBe(allowed ? 'allowed' : null);
      expect(quote.textContent).toContain('Original');
      expect(quote.querySelector('img[data-cid="picture"]')).not.toBeNull();
      expect(quote.querySelector('img[src="https://images.example/logo"]')).not.toBeNull();
      expect(quote.querySelector('a[href="https://site.example/page"]')).not.toBeNull();
    }
  });
});

describe('a signature that is only a picture, in plain text', () => {
  it('leaves no signature line with nothing under it', () => {
    const signature = { identity: { htmlSignature: '<img src="https://example.org/logo.png">' }, separator: true, inNewMail: true, aboveQuote: true };
    const base = { plainTextMode: true, draftText: 'Hi', quoteRemoteAllowed: () => false, signature };
    expect(buildInitialBody({ ...base, mode: 'compose', quoteHeader: null })).toBe('Hi');
    const quoteHeader = { text: 'On Mon, Bob wrote:', html: '' };
    expect(buildInitialBody({ ...base, mode: 'reply', replyTo: { body: 'original' }, quoteHeader })).toBe('Hi\n\nOn Mon, Bob wrote:\n> original');
  });
});
