// While a link check (onBeforeExternalLink) listens, a frame's web links go
// through the open-link page, so "Open in new tab" and a drag meet the check
// too. The frame decided that once, when it was wired: a check that
// registered later left the links with their raw address (security
// re-check, finding 3).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';

vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeEach(() => { vi.stubGlobal('ResizeObserver', NoopResizeObserver); });

const { ConversationEmailBody } = await import('../thread-conversation-view');
const { clearAllHooks, uiHooks } = await import('@/lib/plugin-hooks');
const { resetLinkGateHolder } = await import('@/lib/link-gate-holder');

afterEach(() => {
  vi.unstubAllGlobals();
  clearAllHooks();
  resetLinkGateHolder();
});

function wired() {
  const email = {
    id: 'e1', threadId: 't1', mailboxIds: { a: true }, keywords: { $seen: true },
    from: [{ name: 'Sender', email: 'sender@t.example' }], to: [{ email: 'me@example.org' }],
    subject: 's', receivedAt: '2026-09-26T10:00:00Z', size: 1, preview: 'hi', hasAttachment: false,
    htmlBody: [{ partId: '1', type: 'text/html' }], textBody: [], attachments: [],
    bodyValues: { '1': { value: '<p>hi</p><a id="web" href="https://site.example/a">web</a><a id="mail" href="mailto:a@b.example">mail</a>' } },
  };
  const { container } = render(<ConversationEmailBody email={email as never} allowExternal={false} onAllowExternal={() => {}} />);
  const iframe = container.querySelector('iframe')!;
  const doc = iframe.contentDocument!;
  doc.body.innerHTML = /<body[^>]*>([\s\S]*)<\/body>/.exec(iframe.getAttribute('srcdoc')!)![1];
  fireEvent.load(iframe);
  return doc;
}

describe('a link check that registers after the frame was wired', () => {
  it('shows the destination outside the mail on hover and focus, and copies it from the menu', () => {
    const doc = wired();
    uiHooks.onBeforeExternalLink.register('check', () => true);
    const web = doc.getElementById('web')!;
    const gated = web.getAttribute('href');
    expect(gated).toMatch(/\/open-link#/);
    web.innerHTML = '<strong title="Other address">Click</strong>';
    fireEvent.mouseOver(web.firstChild!);
    expect(screen.getByRole('status')).toHaveTextContent('https://site.example/a');
    fireEvent.mouseOut(web.firstChild!);
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.focusIn(web);
    expect(screen.getByRole('status')).toHaveTextContent('https://site.example/a');
    fireEvent.focusOut(web);
    expect(screen.queryByRole('status')).toBeNull();

    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    expect(fireEvent.contextMenu(web.firstChild!)).toBe(false);
    fireEvent.click(screen.getByTestId('reader-copy-link'));
    expect(writeText).toHaveBeenCalledWith('https://site.example/a');
    expect(web.getAttribute('href')).toBe(gated);
  });

  it('sends the frame\'s web links through the open-link page, and gives them back when it goes', () => {
    const doc = wired();
    const web = doc.getElementById('web')!;
    expect(web.getAttribute('href')).toBe('https://site.example/a');

    const check = uiHooks.onBeforeExternalLink.register('check', () => true);
    expect(web.getAttribute('href')).toMatch(/\/open-link#[0-9a-f]{32}$/);
    expect(doc.getElementById('mail')!.getAttribute('href')).toBe('mailto:a@b.example');

    check.dispose();
    expect(web.getAttribute('href')).toBe('https://site.example/a');
  });
});
