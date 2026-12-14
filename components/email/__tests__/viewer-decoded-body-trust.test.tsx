// A message forwarded as an attachment, or an Outlook winmail.dat, is shown
// in place of an empty outer body. Its remote content was loaded under the
// outer sender's trust, though the attached message can come from anyone
// (review O5). No sender's trust covers it now: its From line is unchecked
// text it brings along.
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
  useIsDesktop: () => true,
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
const { useAuthStore } = await import('@/stores/auth-store');
const { useSettingsStore } = await import('@/stores/settings-store');

const EML = [
  'From: Bank <service@bank.example>',
  'To: me@example.org',
  'Subject: Inner',
  'MIME-Version: 1.0',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p>Forwarded body</p><img src="https://tracker.example/inner.gif">',
  '',
].join('\r\n');

const client = new Proxy({
  getAccountId: () => 'me',
  fetchBlobArrayBuffer: async () => new TextEncoder().encode(EML).buffer,
} as Record<string, unknown>, {
  get: (target, prop) => (prop in target ? target[prop as string] : prop === 'then' ? undefined : vi.fn().mockResolvedValue(null)),
}) as unknown as IJMAPClient;

const mailboxes = [{ id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } }] as unknown as Mailbox[];

const forwarded = {
  id: 'm1', blobId: 'b1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
  from: [{ name: 'Friend', email: 'friend@t.example' }], to: [{ email: 'me@example.org' }],
  subject: 'Fwd', receivedAt: '2026-01-01T00:00:00Z', preview: '', hasAttachment: true, size: 100,
  textBody: [], htmlBody: [], bodyValues: {},
  attachments: [{ partId: '2', blobId: 'eml', type: 'message/rfc822', name: 'fwd.eml', size: 300 }],
} as unknown as Email;

const original = useSettingsStore.getState();
beforeEach(() => {
  useAuthStore.setState({ client } as never);
  useSettingsStore.setState({ markAsReadDelay: -1, externalContentPolicy: 'ask', trustedSenders: [] } as never);
});
afterEach(() => useSettingsStore.setState({
  externalContentPolicy: original.externalContentPolicy,
  trustedSenders: original.trustedSenders,
} as never));

async function openForwarded() {
  const view = render(<EmailViewer email={forwarded} isLoading={false} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" />);
  await waitFor(() => expect(view.container.querySelector('iframe')?.getAttribute('srcdoc')).toContain('Forwarded body'), { timeout: 5000 });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return view.container.querySelector('iframe')!.getAttribute('srcdoc')!;
}

const LOADS_TRACKER = /<img[^>]*\ssrc="https:\/\/tracker/;

describe('an attached message under a trusted outer sender', () => {
  it('keeps its remote content blocked and offers to load it for this message', async () => {
    useSettingsStore.getState().addTrustedSender('friend@t.example');
    const srcdoc = await openForwarded();
    expect(srcdoc).not.toMatch(LOADS_TRACKER);
    expect(srcdoc).toMatch(/img-src data: blob:;/);
    expect(screen.getByTestId('external-content-notice')).toBeInTheDocument();
    expect(screen.queryByText('trust_sender')).toBeNull();
  }, 30_000);

  it('does not take the trusted address it claims to be from either', async () => {
    useSettingsStore.getState().addTrustedSender('service@bank.example');
    expect(await openForwarded()).not.toMatch(LOADS_TRACKER);
  }, 30_000);

  it('loads it when the policy allows everyone\'s remote content', async () => {
    useSettingsStore.setState({ externalContentPolicy: 'allow' });
    expect(await openForwarded()).toMatch(LOADS_TRACKER);
  }, 30_000);
});
