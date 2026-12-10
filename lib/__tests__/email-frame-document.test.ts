// The frame root carried the reading settings and the app's theme id as
// attributes, there only to make a new document when they change. A mail's
// CSS can select attributes (html[data-surface*="dark"]{background:url(...)}):
// with remote content allowed it could tell its sender the user's theme and
// settings (review R2). They are a comment in the head now.
import { describe, expect, it } from 'vitest';
import { buildEmailFrameDocument, frameKeyComment } from '@/lib/email-frame-document';

const frame = (over: Partial<Parameters<typeof buildEmailFrameDocument>[0]> = {}) => buildEmailFrameDocument({
  html: '<p>hi</p>', hasStyleTag: false, csp: "default-src 'none'", lang: 'de', readingKey: '1.25/12/p',
  readingCss: '', recolorDark: true, ownDarkStyles: false, surfaceId: 'midnight-blue', spacing: 'auto',
  noPrint: false, noDownloads: false, ...over,
});

describe('the frame root', () => {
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
