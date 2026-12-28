import { describe, it, expect, vi } from 'vitest';
import { getRenderableHtmlBody } from '../email-body-selection';
import { htmlToReadableText } from '../html-to-readable-text';
import { holdAutoDirections } from '../text-direction';
import { groupNativeReplyQuote } from '../quote-collapse';
import { buildEmailFrameDocument } from '../email-frame-document';
import { sanitizeEmailBodyForIframe } from '../email-sanitization';

// Chromium works `dir="auto"` out again for every part it parses, so none of it
// reaches the frame: the direction is in the document from the start.
describe('the direction of a mail body', () => {
  const frame = (body: string) => buildEmailFrameDocument({
    html: sanitizeEmailBodyForIframe(body, true).html, hasStyleTag: false, csp: '', lang: null, readingKey: '', readingCss: '',
    recolorDark: false, ownDarkStyles: false, surfaceId: null, spacing: 'auto', noPrint: false, noDownloads: false,
  });
  const parsed = (body: string) => new DOMParser().parseFromString(frame(body), 'text/html').body;

  it.each([
    ['<p>Hello</p>', 'ltr'],
    ['<p>12, 34!</p>', 'ltr'],
    ['<style>p { color: red }</style><p>שלום</p>', 'rtl'],
    ['<div dir="ltr">Hello</div><p>مرحبا</p>', 'rtl'],
  ])('is that of the first letter of %s', (body, dir) => {
    expect(parsed(body).getAttribute('dir')).toBe(dir);
  });

  it('is written out for dir="auto" and <bdi> the mail has itself', () => {
    const body = parsed('<div id="x" dir="AUTO"><bdi>abc</bdi> שלום</div><bdi>123 אב</bdi>');
    expect([...body.querySelectorAll('div, bdi')].map((el) => el.getAttribute('dir'))).toEqual(['rtl', 'ltr', 'rtl']);
  });

  // Nested ones are quadratic to any parser, not only to the frame.
  it('lets no parser see a dir="auto" or <bdi> of the mail\'s', () => {
    const parse = vi.spyOn(DOMParser.prototype, 'parseFromString');
    const body = '<div dir=auto><div DIR = "a&#117;to"><bdi>a</bdi><p data-reply-quote-start="true">x:</p><div data-quoted-html>q</div></div></div>';
    const email = {
      htmlBody: [{ partId: '1', type: 'text/html' }, { partId: '2', type: 'text/plain' }],
      textBody: [{ partId: '1', type: 'text/html' }],
      bodyValues: { 1: { value: body }, 2: { value: 'footer' } },
    } as never;
    const joined = getRenderableHtmlBody(email)!;
    const grouped = groupNativeReplyQuote(joined);
    htmlToReadableText(body);
    const shown = frame(grouped);
    for (const [markup] of parse.mock.calls) expect(markup).not.toMatch(/dir\s*=\s*["']?(?:auto|a&#)|<bdi(?! dir="(?:ltr|rtl)")/i);
    expect(shown).toContain('<bdi dir="ltr">');
    expect(shown).not.toContain('bw-bdi');
    parse.mockRestore();
  });

  // Only an attribute of a tag is changed: a link or a text that says the
  // same stays as the sender wrote it.
  it.each([
    '<a href="https://e.test/?dir=auto">x</a>',
    "<a href='https://e.test/?dir=auto'>x</a>",
    '<a href=https://e.test/?dir=auto>x</a>',
    '<p>write dir=auto or dir="auto" here, and &lt;bdi&gt;</p>',
    '<p title="dir=auto <bdi>">x</p>',
    '<!-- <p dir=auto> --><style>a::after{content:"<bdi dir=auto>"}</style><textarea><p dir=auto></textarea>',
  ])('leaves every character of %s', (body) => {
    expect(holdAutoDirections(body)).toBe(body);
    expect(htmlToReadableText(body)).not.toMatch(/bw-/);
  });

  it.each(['<p dir=auto>', '<p DIR = "AU&#84;O">', '<p dir="auto\t">', '<img alt=">" dir=\'auto\'>', '<svg><style><div dir=auto>'])('holds the attribute in %s', (body) => {
    expect(holdAutoDirections(body)).toMatch(/"bw-auto-/);
  });
});
