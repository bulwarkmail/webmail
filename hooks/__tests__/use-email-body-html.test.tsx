// Decoded bodies (a crypto plugin's, a winmail.dat's, an attached message's)
// are held raw and sanitized on every render: switching remote content off
// blocks them again at once, with the strict frame CSP.
import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';
import type { Email } from '@/lib/jmap/types';
import { useEmailBodyHtml, type DecodedBodies } from '@/hooks/use-email-body-html';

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
