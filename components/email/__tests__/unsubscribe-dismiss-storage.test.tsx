import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useSettingsStore } from '@/stores/settings-store';

// The reader remembers dismissed unsubscribe offers in localStorage. With
// that storage blocked (a private window, a policy) the reader still opens,
// and dismissing an offer still hides it.

vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: true, isTablet: false, isDesktop: false }),
  useMediaQuery: () => true,
  useIsDesktop: () => false,
  useIsMobile: () => true,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', NoopResizeObserver);

const { EmailViewer } = await import('../email-viewer');

const KEY = 'dismissed-unsub-banners';
const mailboxes = [{ id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } }] as unknown as Mailbox[];
const email = {
  id: 'm1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
  from: [{ name: 'News', email: 'news@example.com' }], to: [{ name: 'Me', email: 'me@example.com' }],
  subject: 'Weekly', receivedAt: '2026-12-04T04:29:00Z', preview: 'Weekly', hasAttachment: false, size: 100,
  textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [], attachments: [],
  bodyValues: { '1': { value: 'Body', isTruncated: false } },
  headers: { 'List-Unsubscribe': '<mailto:unsubscribe@example.com>' }, messageId: 'unsub-1',
} as unknown as Email;

const offer = (container: HTMLElement) => container.querySelector('[data-mobile-unsubscribe]');

beforeEach(() => {
  useSettingsStore.setState({ interfaceLayout: 'default', markAsReadDelay: -1 });
  const getItem = Storage.prototype.getItem;
  const setItem = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
    if (key === KEY) throw new DOMException('blocked', 'SecurityError');
    return getItem.call(this, key);
  });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
    if (key === KEY) throw new DOMException('blocked', 'SecurityError');
    return setItem.call(this, key, value);
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('dismissed unsubscribe offers with storage blocked', () => {
  it('opens the message and hides the offer once dismissed', async () => {
    const { container } = render(
      <EmailViewer email={email} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />,
    );
    const notice = offer(container) as HTMLElement;
    expect(notice).not.toBeNull();

    // No login to send the unsubscribe mail from: it fails, and the error is the dismiss button.
    fireEvent.click(within(notice).getByText('email_viewer.unsubscribe_banner.button'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'email_viewer.unsubscribe_banner.confirm_button' }));
    });
    const dismiss = await screen.findByText('email_viewer.unsubscribe_banner.error');
    expect(() => fireEvent.click(dismiss)).not.toThrow();
    expect(offer(container)).toBeNull();
  });

  it('still shows the offer on another message when neither has a Message-ID', async () => {
    const reader = (id: string) => (
      <EmailViewer email={{ ...email, id, messageId: undefined }} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />
    );
    const { container, rerender } = render(reader('m1'));
    fireEvent.click(within(offer(container) as HTMLElement).getByText('email_viewer.unsubscribe_banner.button'));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'email_viewer.unsubscribe_banner.confirm_button' }));
    });
    fireEvent.click(await screen.findByText('email_viewer.unsubscribe_banner.error'));
    expect(offer(container)).toBeNull();
    rerender(reader('m2'));
    expect(offer(container)).not.toBeNull();
  });
});
