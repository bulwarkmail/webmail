import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useSettingsStore } from '@/stores/settings-store';

// #2328: one domain-level trust from the external images banner covers every
// sender at that domain, while the existing authentication safeguard still
// decides whether trust may be offered at all.

const stable = vi.hoisted(() => {
  const t = (key: string) => key;
  const format = { dateTime: (d: Date | string) => String(d), relativeTime: (d: Date | string) => String(d), number: (n: number) => String(n) };
  return { t, format };
});
vi.mock('next-intl', () => ({
  useTranslations: () => stable.t,
  useLocale: () => 'en',
  useFormatter: () => stable.format,
}));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));
vi.mock('@/hooks/use-own-domain-address', () => ({ useOwnDomainAddress: () => (address: string) => address }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const { EmailViewer } = await import('../email-viewer');

const mailboxes = [{ id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } }] as unknown as Mailbox[];
const message = (id: string, sender: string, authResults?: Record<string, unknown>) => ({
  id, blobId: `b-${id}`, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true },
  from: [{ name: 'News', email: sender }], to: [{ email: 'me@example.org' }],
  subject: 'Offer', receivedAt: '2026-10-01T10:00:00Z', preview: 'Hello', hasAttachment: false, size: 100,
  textBody: [], htmlBody: [{ partId: '1', type: 'text/html' }], attachments: [],
  bodyValues: { '1': { value: '<p>Hello</p><img src="https://cdn.shop.example/hero.jpg">' } },
  ...(authResults ? { authenticationResults: authResults } : {}),
}) as unknown as Email;
const viewer = (email: Email) => (
  <EmailViewer email={email} isLoading={false} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />
);
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

afterEach(() => {
  useSettingsStore.setState({ externalContentPolicy: 'ask', trustedSenders: [] });
});

describe('domain trust from the external images banner', () => {
  it('offers to trust @domain and applies it to other senders at that domain', async () => {
    useSettingsStore.setState({ externalContentPolicy: 'ask', trustedSenders: [] });
    const { container, unmount } = render(viewer(message('e1', 'news@shop.example')));
    await settle();
    expect(screen.getByTestId('external-content-notice')).toBeTruthy();
    expect(screen.getByText('trust_domain')).toBeTruthy();

    fireEvent.click(screen.getByText('trust_domain'));
    await settle();
    expect(useSettingsStore.getState().trustedSenders).toEqual(['@shop.example']);
    expect(screen.queryByTestId('external-content-notice')).toBeNull();
    expect(container.querySelector('iframe')?.getAttribute('srcdoc') ?? '').toMatch(/\ssrc="https:\/\/cdn\.shop\.example/);
    unmount();

    // A different sender at the same domain no longer asks.
    const other = render(viewer(message('e2', 'billing@shop.example')));
    await settle();
    expect(other.container.querySelector('iframe')?.getAttribute('srcdoc') ?? '').toMatch(/\ssrc="https:\/\/cdn\.shop\.example/);
    expect(other.queryByTestId('external-content-notice')).toBeNull();
  });

  it('does not offer domain trust when the sender check speaks against the From', async () => {
    useSettingsStore.setState({ externalContentPolicy: 'ask', trustedSenders: [] });
    const failed = { spf: { result: 'fail', domain: 'other.example' }, dkim: { result: 'none' }, dmarc: { result: 'fail', policy: 'none' } };
    render(viewer(message('e3', 'mallory@shop.example', failed)));
    await settle();
    expect(screen.queryByText('trust_domain')).toBeNull();
    expect(screen.queryByText('trust_sender')).toBeNull();
  });
});
