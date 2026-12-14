// The reader hides a picture that fails to load (a dead or unreachable
// address) instead of leaving the browser's broken-image box and its alt
// text, which read as stray words in an image-only mail. A conversation
// message kept them.
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render } from '@testing-library/react';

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

describe('a broken picture in a conversation message', () => {
  it('is hidden once the body is wired up', () => {
    const email = {
      id: 'e1', threadId: 't1', mailboxIds: { a: true }, keywords: { $seen: true },
      from: [{ name: 'Sender', email: 'sender@t.example' }], to: [{ email: 'me@example.org' }],
      subject: 's', receivedAt: '2026-09-26T10:00:00Z', size: 1, preview: 'hi', hasAttachment: false,
      htmlBody: [{ partId: '1', type: 'text/html' }], textBody: [], attachments: [],
      bodyValues: { '1': { value: '<p>hi</p><img id="logo" src="https://dead.t.example/logo.png" alt="logo">' } },
    };
    const { container } = render(<ConversationEmailBody email={email as never} allowExternal onAllowExternal={() => {}} />);
    const iframe = container.querySelector('iframe')!;
    // jsdom does not load srcdoc: put the sanitized body in by hand.
    const doc = iframe.contentDocument!;
    doc.body.innerHTML = /<body[^>]*>([\s\S]*)<\/body>/.exec(iframe.getAttribute('srcdoc')!)![1];
    fireEvent.load(iframe);
    const img = doc.getElementById('logo') as HTMLImageElement;
    expect(img.style.display).toBe('');
    img.dispatchEvent(new Event('error'));
    expect(img.style.display).toBe('none');
  }, 30_000);
});
