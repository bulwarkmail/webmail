import { render, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useSettingsStore } from '@/stores/settings-store';

// The phone sender header: its sender, recipients and date used to stack
// into six lines. It now reads like a mail app's: name and short date on
// the top row, one recipient line, and the unsubscribe offer quiet below.

vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: true, isTablet: false, isDesktop: false }),
  useMediaQuery: () => true,
  useIsDesktop: () => false,
  useIsMobile: () => true,
}));

vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));

vi.mock('@/components/plugins/plugin-slot', () => ({
  PluginSlot: () => null,
}));

vi.mock('@/hooks/use-plugin-slot-offers', () => ({
  usePluginSlotOffers: () => [],
}));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal('ResizeObserver', NoopResizeObserver);

const { EmailViewer } = await import('../email-viewer');

const mailboxes: Mailbox[] = [
  { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
] as unknown as Mailbox[];

function mail(overrides: Partial<Email> = {}): Email {
  return {
    id: 'm1',
    blobId: 'b1',
    threadId: 't1',
    mailboxIds: { inbox: true },
    keywords: { $seen: true },
    from: [{ name: 'github-actions[bot]', email: 'notifications@github.com' }],
    to: [{ name: 'stalwartlabs/stalwart', email: 'stalwart@example.com' }],
    subject: 'Release v1.2.3',
    receivedAt: '2026-12-04T04:29:00Z',
    preview: 'Release',
    hasAttachment: false,
    size: 100,
    textBody: [{ partId: '1', type: 'text/plain' }],
    htmlBody: [],
    attachments: [],
    bodyValues: { '1': { value: 'Body', isTruncated: false } },
    ...overrides,
  } as unknown as Email;
}

function renderViewer(email: Email) {
  const utils = render(
    <EmailViewer email={email} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />,
  );
  const header = utils.container.querySelector('[data-mobile-sender-header]') as HTMLElement;
  return { ...utils, header };
}

describe('the phone sender header', () => {
  beforeEach(() => {
    useSettingsStore.setState({ interfaceLayout: 'default', markAsReadDelay: -1 });
  });

  it('shows two recipients and a clickable count per line', () => {
    const email = mail({
      to: [
        { name: 'stalwartlabs/stalwart', email: 'stalwart@example.com' },
        { name: 'Bob', email: 'bob@example.com' },
        { name: 'Carol', email: 'carol@example.com' },
      ],
      cc: [
        { name: 'Subscribed', email: 'sub@example.com' },
        { name: 'Dana', email: 'dana@example.com' },
        { name: 'Eve', email: 'eve@example.com' },
      ],
    });
    const { header, container } = renderViewer(email);
    const line = header.querySelector('[data-message-recipients]') as HTMLElement;
    expect(line).not.toBeNull();
    // Two of each are named; the third is the count.
    expect(within(line).getByText('stalwartlabs/stalwart')).toBeInTheDocument();
    expect(within(line).getByText('Bob')).toBeInTheDocument();
    expect(within(line).queryByText('Carol')).toBeNull();
    expect(within(line).getByText('cc:')).toBeInTheDocument();
    expect(within(line).getByText('Subscribed')).toBeInTheDocument();
    expect(within(line).getByText('Dana')).toBeInTheDocument();
    expect(within(line).queryByText('Eve')).toBeNull();

    // Both counts are buttons that open the same details as the chevron.
    const counts = within(line).getAllByRole('button', { name: 'more_count' });
    expect(counts).toHaveLength(2);
    expect(container.querySelector('[data-message-details]')).toBeNull();
    fireEvent.click(counts[0]);
    expect(container.querySelector('[data-message-details]')).not.toBeNull();
  });

  it('tucks the details behind a chevron that opens the full panel', () => {
    const { header, container } = renderViewer(mail());
    const toggle = header.querySelector('[data-message-details-toggle]') as HTMLElement;
    expect(toggle.getAttribute('aria-label')).toBe('show_details');
    expect(container.querySelector('[data-message-details]')).toBeNull();

    fireEvent.click(toggle);
    expect(container.querySelector('[data-message-details]')).not.toBeNull();
    expect(toggle.getAttribute('aria-label')).toBe('hide_details');
  });

  it('puts the unsubscribe offer on its own line under the recipients', () => {
    const email = mail({
      headers: { 'List-Unsubscribe': '<mailto:unsubscribe@example.com>' },
      messageId: 'unsub-1',
    });
    const { header } = renderViewer(email);
    const notice = header.querySelector('[data-mobile-unsubscribe]') as HTMLElement;
    expect(notice).not.toBeNull();
    expect(within(notice).getByText('email_viewer.unsubscribe_banner.button')).toBeInTheDocument();
    expect(notice.querySelector('[data-message-recipients]')).toBeNull();
  });

  it('shows a compact date rather than the full weekday one', () => {
    const { header } = renderViewer(mail());
    const time = header.querySelector('time') as HTMLTimeElement;
    expect(time).not.toBeNull();
    expect(time.dateTime).toBe('2026-12-04T04:29:00Z');
    // The full date stays in the hover title.
    expect(time.title).toContain('2026');
    expect(time.textContent?.length).toBeLessThan(20);
  });

  // A tablet shows the date in the subject row (sm and up), so the sender
  // row leaves it out there instead of showing it twice.
  it('leaves the date to the subject row from sm up', () => {
    const { header } = renderViewer(mail());
    const time = header.querySelector('[data-mobile-sender-date]') as HTMLElement;
    expect(time.classList.contains('sm:hidden')).toBe(true);
  });

  // A display name alone hides who really sent the mail ('PayPal' from
  // any address), so the address stays visible under it.
  it('shows the sender address under the display name', () => {
    const { header } = renderViewer(mail());
    const address = header.querySelector('[data-mobile-sender-address]') as HTMLElement;
    expect(address).not.toBeNull();
    expect(address.textContent).toBe('notifications@github.com');
  });
});
