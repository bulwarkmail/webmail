// The frame root carried the reading settings and the app's theme id as
// attributes, there only to make a new document when they change. A mail's
// CSS can select attributes (html[data-surface*="dark"]{background:url(...)}):
// with remote content allowed it could tell its sender the user's theme and
// settings (review R2). They are a comment in the head now.
import { describe, expect, it } from 'vitest';
import { buildEmailFrameDocument, frameKeyComment } from '@/lib/email-frame-document';
import { emailIframeCsp, sanitizeEmailBodyForIframe } from '@/lib/email-sanitization';

const frame = (over: Partial<Parameters<typeof buildEmailFrameDocument>[0]> = {}) => buildEmailFrameDocument({
  html: '<p>hi</p>', hasStyleTag: false, csp: "default-src 'none'", lang: 'de', readingKey: '1.25/12/p',
  readingCss: '', recolorDark: true, ownDarkStyles: false, surfaceId: 'midnight-blue', spacing: 'auto',
  noPrint: false, noDownloads: false, ...over,
});

describe('the frame root', () => {
  it.each([true, false])('keeps conditional images off the network while blocked (dark=%s)', (dark) => {
    const raw = [
      '<picture><source media="(prefers-color-scheme: dark)" srcset="https://images.example/dark"><img src="https://images.example/light"></picture>',
      '<style>html.bulwark-dark-pending p{background:url(https://images.example/pending)}',
      '@media(min-width:300px){p{background:url(https://images.example/wide)}}',
      '@container(min-width:100px){p{background:url(https://images.example/card)}}</style><p>Text</p>',
    ].join('');
    for (const blocked of [true, false]) {
      const { html } = sanitizeEmailBodyForIframe(raw, blocked);
      const markup = frame({ html, hasStyleTag: true, recolorDark: dark, csp: emailIframeCsp(blocked) });
      const doc = new DOMParser().parseFromString(markup, 'text/html');
      const css = doc.body.querySelector('style')!.textContent ?? '';
      expect(css).toContain('@media');
      for (const path of ['pending', 'wide', 'card']) {
        expect(css.includes(`https://images.example/${path}`), path).toBe(!blocked);
      }
      expect(doc.querySelector('source')!.getAttribute('srcset')).toBe(blocked ? null : 'https://images.example/dark');
      const img = doc.querySelector('img')!;
      if (blocked) {
        expect(css).not.toContain('images.example');
        expect(img.src).toMatch(/^data:image\/gif/);
      } else {
        expect(img.src).toBe('https://images.example/light');
      }
      if (blocked) expect(markup).toContain('img-src data: blob:;');
    }
  });

  it('carries nothing about the app a mail\'s CSS could select', () => {
    const root = /<html[^>]*>/.exec(frame())![0];
    expect(root).not.toMatch(/\sdata-/);
    expect(root).not.toContain('midnight');
    expect(root).not.toContain('1.25');
  });

  it('still makes a new document for a new theme or reading setting', () => {
    expect(frame()).not.toBe(frame({ surfaceId: 'paper' }));
    expect(frame()).not.toBe(frame({ readingKey: '1/0' }));
  });

  it('writes a theme id that can\'t end the comment', () => {
    const comment = frameKeyComment('1/0', 'x--><img src=https://t.example/>');
    expect(comment.match(/-->/g)).toHaveLength(1);
    expect(comment.endsWith('-->')).toBe(true);
    expect(comment).not.toContain('<img');
  });
});
