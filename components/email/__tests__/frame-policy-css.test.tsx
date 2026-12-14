// "No printing" and "No downloads" put rules into the body frame. A mail's
// own <style> came later in the document and, at equal importance, won:
// @media print { html, body { display: block !important } } printed the
// message anyway, and on WebKit, where only CSS guards long-press saving, a
// mail could switch -webkit-touch-callout back on (review R1). The rules now
// sit in the first cascade layer, whose important declarations beat the
// mail's; a mail's own @layer rules and its inline values for those
// properties are taken out.
import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import { NO_DEVICE_LIMITS } from '@/lib/device-policy';

vi.mock('@/hooks/use-device-policy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-device-policy')>()),
  useDevicePolicy: () => ({ ...NO_DEVICE_LIMITS, noPrint: true, noDownloads: true }),
}));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', NoopResizeObserver);

const { ConversationEmailBody } = await import('../thread-conversation-view');
const { sanitizeEmailBodyForIframe } = await import('@/lib/email-sanitization');

const HOSTILE = [
  '<style>@media print{html,body{display:block!important;visibility:visible!important}}img{-webkit-user-drag:auto!important;-webkit-touch-callout:default!important}</style>',
  '<style>@layer bulwark-policy{@media print{html,body{display:block!important}}}</style>',
  '<style>@l\\61yer x, bulwark-policy;</style>',
  '<p>hi</p><img id="pic" src="cid:p@x" style="-webkit-touch-callout: default !important; color: red; -WEBKIT-user-drag:element">',
].join('');

const LAYERED = '@layer bulwark-policy{@media print{html,body{display:none!important}}img,picture,video,svg{-webkit-user-drag:none!important;user-drag:none!important;-webkit-touch-callout:none!important}}';

function conversationSrcdoc(html: string) {
  const email = {
    id: 'e1', threadId: 't1', mailboxIds: { a: true }, keywords: { $seen: true },
    from: [{ name: 'Sender', email: 'sender@t.example' }], to: [{ email: 'me@example.org' }],
    subject: 's', receivedAt: '2026-09-26T10:00:00Z', size: 1, preview: 'hi', hasAttachment: false,
    htmlBody: [{ partId: '1', type: 'text/html' }], textBody: [], attachments: [],
    bodyValues: { '1': { value: html } },
  };
  const { container } = render(<ConversationEmailBody email={email as never} allowExternal={false} onAllowExternal={() => {}} />);
  const iframe = container.querySelector('iframe')!;
  return { iframe, srcdoc: iframe.getAttribute('srcdoc') ?? '' };
}

describe('device-policy CSS in the body frame', () => {
  it('disables saving and hand-off on built-in media controls before load', () => {
    const { srcdoc } = conversationSrcdoc('<audio controls></audio><video controls controlslist="nofullscreen"></video>');
    const doc = new DOMParser().parseFromString(srcdoc, 'text/html');
    for (const tag of ['video', 'audio']) {
      const media = doc.querySelector(tag)!;
      expect(media.hasAttribute('controls')).toBe(true);
      const tokens = media.getAttribute('controlslist')?.split(/\s+/);
      expect(tokens).toContain('nodownload');
      if (tag === 'video') expect(tokens).toContain('nofullscreen');
      expect(tokens).toContain('noremoteplayback');
      expect(media.hasAttribute('disableremoteplayback')).toBe(true);
    }
    expect(doc.querySelector('video')!.hasAttribute('disablepictureinpicture')).toBe(true);
  });

  it('declares the policy rules in the first cascade layer, ahead of every other style', () => {
    const { srcdoc } = conversationSrcdoc(HOSTILE);
    const head = /<head>([\s\S]*?)<\/head>/.exec(srcdoc)![1];
    const firstStyle = /<style>([\s\S]*?)<\/style>/.exec(head)![1];
    expect(firstStyle.startsWith(LAYERED)).toBe(true);
  });

  it('leaves the mail no @layer of its own to join or come before that layer', () => {
    const { srcdoc } = conversationSrcdoc(HOSTILE);
    const body = /<body[^>]*>([\s\S]*)<\/body>/.exec(srcdoc)![1];
    expect(body).not.toMatch(/@layer/i);
    expect(body).not.toMatch(/@l\\61yer/i);
  });

  it('takes the policy properties out of the mail\'s inline styles, which beat any layer', () => {
    const { srcdoc } = conversationSrcdoc(HOSTILE);
    const pic = /<img id="pic"[^>]*>/.exec(srcdoc)![0];
    expect(pic).not.toMatch(/touch-callout|user-drag/i);
    expect(pic).toContain('color: red');
  });

  it('keeps the frame off a printout of the page', () => {
    const { iframe } = conversationSrcdoc('<p>hi</p>');
    expect(iframe.className).toContain('print:hidden');
  });

  it('applies the same sanitizer rules to every iframe body', () => {
    const { html } = sanitizeEmailBodyForIframe(HOSTILE, false);
    expect(html).not.toMatch(/@layer/i);
    expect(/<img id="pic"[^>]*>/.exec(html)![0]).not.toMatch(/touch-callout/i);
  });
});

// A CSS comment hid the property name from the inline-style strip:
// `/**/-webkit-user-drag:element` is the property as the browser reads it
// (security re-check, finding 4).
describe('policy properties hidden in an inline style', () => {
  it.each([
    '/**/-webkit-user-drag:element',
    '-webkit-user-/**/drag:element',
    '/* x */ -WEBKIT-USER-DRAG : element !important',
    '-webkit-touch-/*a*/callout:/*b*/default',
    'color:red;/*;*/-webkit-touch-callout:default',
    '-webkit-user-\\64 rag:element',
    '\\2d webkit-touch-callout:default',
    '-webkit-touch-callout:default/* unclosed',
  ])('are taken out: %s', (style) => {
    const { html } = sanitizeEmailBodyForIframe(`<img id="pic" src="cid:p@x" style="${style}">`, false);
    const pic = /<img id="pic"[^>]*>/.exec(html)![0];
    expect(pic).not.toMatch(/user-drag|touch-callout/i);
  });

  it('leaves the other declarations of the style', () => {
    const { html } = sanitizeEmailBodyForIframe('<p id="t" style="color: red; /**/-webkit-user-drag: element; margin: 0">x</p>', false);
    const p = /<p id="t"[^>]*>/.exec(html)![0];
    expect(p).toContain('color: red');
    expect(p).toContain('margin: 0');
  });
});
