// @vitest-environment jsdom
// Remote content of a trusted sender loads without asking, as long as the server's checks back the address.
import { cleanup, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';

vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({ useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }) }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
const { EmailViewer } = await import('../email-viewer');
const { useConversationExternalContent } = await import('../use-conversation-external-content');
const { useSettingsStore } = await import('@/stores/settings-store');

const mail = (overrides: Record<string, unknown> = {}) => ({
  id: 'e1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true }, size: 1, preview: 'hi', hasAttachment: false,
  from: [{ name: 'News', email: 'news@shop.example' }], to: [{ email: 'me@example.org' }], subject: 's', receivedAt: '2026-01-01T00:00:00Z',
  htmlBody: [{ partId: '1', type: 'text/html' }], textBody: [], attachments: [],
  bodyValues: { 1: { value: '<p>Hi</p><img src="https://cdn.shop.example/p.png">' } }, ...overrides,
}) as unknown as Email;
const passed = { spf: { result: 'pass', domain: 'shop.example' }, dkim: { result: 'pass', domain: 'shop.example' }, dmarc: { result: 'pass', policy: 'reject' } };
const failed = { spf: { result: 'pass', domain: 'other.example' }, dkim: { result: 'none' }, dmarc: { result: 'fail', policy: 'none' } };
const unbacked = { spf: { result: 'pass', domain: 'other.example' }, dkim: { result: 'none' }, dmarc: { result: 'none' } };

const settingsAtStart = useSettingsStore.getState();
beforeEach(() => { useSettingsStore.setState({ externalContentPolicy: 'ask', trustedSenders: ['news@shop.example'] }); });
afterEach(() => { cleanup(); useSettingsStore.setState(settingsAtStart, true); });

const readerLoads = (email: Email) => {
  render(<EmailViewer email={email} isLoading={false} mailboxes={[]} selectedMailbox="inbox" currentMailboxRole="inbox" onReply={() => {}} />);
  return /\ssrc="https:\/\/cdn\.shop\.example\/p\.png"/.test(document.querySelector('iframe')!.getAttribute('srcdoc') ?? '');
};
const conversationLoads = (email: Email) => renderHook(() => useConversationExternalContent()).result.current.isAllowed(email);

describe.each([['the reader', readerLoads], ['a conversation', conversationLoads]])('remote content of a trusted sender in %s', (_name, loads) => {
  it('loads when the checks pass', () => expect(loads(mail({ authenticationResults: passed }))).toBe(true));
  it('loads where the server writes no results', () => expect(loads(mail())).toBe(true));
  it('loads in a message from an imported file, which no server checked', () => {
    expect(loads(mail({ authenticationResults: failed, keywords: { $seen: true, $imported: true } }))).toBe(true);
  });
  it('asks when the checks fail or don\'t back the address', () => {
    expect(loads(mail({ authenticationResults: failed }))).toBe(false);
    cleanup();
    expect(loads(mail({ authenticationResults: unbacked }))).toBe(false);
  });
});

it('still offers to load it for the one message', () => {
  readerLoads(mail({ authenticationResults: failed }));
  expect(screen.getByText(/load_external|load_images|load_content/)).toBeTruthy();
});
