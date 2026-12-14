// The body frame's links came alive first and its click gate was added
// about ten set-up steps later, all in one try/catch: a step that threw on
// some mail left the links live with no gate (review O3). The gate now goes
// on first, and the links only get their address once every step held.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';

const broken = vi.hoisted(() => ({ quote: false }));
vi.mock('@/lib/quote-collapse', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/quote-collapse')>();
  return {
    ...real,
    setupQuoteCollapse: (...args: Parameters<typeof real.setupQuoteCollapse>) => {
      if (broken.quote) throw new Error('a mail this step chokes on');
      return real.setupQuoteCollapse(...args);
    },
  };
});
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

function wired() {
  const email = {
    id: 'e1', threadId: 't1', mailboxIds: { a: true }, keywords: { $seen: true },
    from: [{ name: 'Sender', email: 'sender@t.example' }], to: [{ email: 'me@example.org' }],
    subject: 's', receivedAt: '2026-09-26T10:00:00Z', size: 1, preview: 'hi', hasAttachment: false,
    htmlBody: [{ partId: '1', type: 'text/html' }], textBody: [], attachments: [],
    bodyValues: { '1': { value: '<p>hi</p><a id="web" href="https://site.example/a">web</a>' } },
  };
  const { container } = render(<ConversationEmailBody email={email as never} allowExternal={false} onAllowExternal={() => {}} />);
  const iframe = container.querySelector('iframe')!;
  // jsdom does not load srcdoc: put the sanitized body in by hand.
  const doc = iframe.contentDocument!;
  doc.body.innerHTML = /<body[^>]*>([\s\S]*)<\/body>/.exec(iframe.getAttribute('srcdoc')!)![1];
  fireEvent.load(iframe);
  return doc;
}

afterEach(() => {
  broken.quote = false;
  vi.restoreAllMocks();
});

describe('body frame wiring', () => {
  it('gives the links their address when every set-up step held', () => {
    expect(wired().getElementById('web')!.getAttribute('href')).toBe('https://site.example/a');
  });

  it('leaves the links held when a set-up step throws, with the gate still on', async () => {
    broken.quote = true;
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    const doc = wired();
    const link = doc.getElementById('web')!;
    expect(link.hasAttribute('href')).toBe(false);
    // A click still opens it, through the gate.
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    link.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    await waitFor(() => expect(open).toHaveBeenCalledWith('https://site.example/a', '_blank', 'noopener,noreferrer'));
  });
});
