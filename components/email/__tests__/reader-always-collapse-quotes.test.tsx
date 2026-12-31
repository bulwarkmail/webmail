import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';

// "Always collapse quoted text" (Settings > Reading): a quote with a signature
// after it stays open by default and starts folded with the setting on, in the
// single-message reader and in a conversation.

const t = Object.assign(
  (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key),
  { raw: (key: string) => key, rich: (key: string) => key, has: () => true },
);
vi.mock('next-intl', () => ({
  useTranslations: () => t,
  useLocale: () => 'en',
}));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));
vi.mock('@/hooks/use-own-domain-address', () => ({ useOwnDomainAddress: () => (address: string) => address }));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const { EmailViewer } = await import('../email-viewer');
const { ThreadConversationView } = await import('../thread-conversation-view');
const { useSettingsStore } = await import('@/stores/settings-store');

// The signature has no "-- " line, so the reader can't tell it from a reply.
const TEXT = 'Sounds good.\n\nTom wrote:\n> what do you think?\n\nJane Doe\nExample Ltd';

const email = {
  id: 'e1', blobId: 'b-e1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
  from: [{ name: 'Jane', email: 'jane@example.com' }], to: [{ name: 'Tom', email: 'tom@example.com' }],
  subject: 'Re: Plan', sentAt: '2026-11-01T12:00:00Z', receivedAt: '2026-11-01T12:00:00Z', preview: 'Sounds good.',
  hasAttachment: false, size: 100, htmlBody: [], attachments: [],
  textBody: [{ partId: '1', type: 'text/plain' }], bodyValues: { '1': { value: TEXT } },
} as unknown as Email;

const mailboxes = [
  { id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } },
] as unknown as Mailbox[];

const readers = [
  ['the reader', () => render(
    <EmailViewer email={email} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" isLoading={false} />,
  )],
  ['a conversation', () => render(
    <ThreadConversationView
      thread={{ threadId: 't1', emails: [email], latestEmail: email } as never}
      emails={[email]}
      onBack={() => {}}
    />,
  )],
] as const;

describe.each(readers)('quoted text with a signature after it, in %s', (_name, show) => {
  beforeEach(() => {
    useSettingsStore.getState().resetToDefaults();
  });

  it('stays open by default', () => {
    const { container } = show();
    expect(container.textContent).toContain('what do you think?');
    expect(container.querySelector('details')).toBeNull();
  });

  it('starts folded with "Always collapse quoted text"', () => {
    useSettingsStore.setState({ alwaysCollapseQuotes: true });
    const { container } = show();
    const folded = container.querySelector('details');
    expect(folded).not.toBeNull();
    expect(folded!.open).toBe(false);
    expect(folded!.textContent).toContain('what do you think?');
    expect(folded!.textContent).not.toContain('Jane Doe');
    expect(container.textContent).toContain('Jane Doe');
  });
});
