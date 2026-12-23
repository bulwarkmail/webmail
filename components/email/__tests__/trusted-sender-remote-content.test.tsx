// @vitest-environment jsdom
// Remote content of a trusted sender loads without asking, as long as no check speaks against the address.
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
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
const throughService = { spf: { result: 'pass', domain: 'other.example' }, dkim: { result: 'none' }, dmarc: { result: 'none' } };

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
  it('loads when the mail only lacks a pass of its own domain', () => {
    expect(loads(mail({ authenticationResults: throughService }))).toBe(true);
    cleanup();
    expect(loads(mail({ authenticationResults: { spf: { result: 'none', domain: 'shop.example' }, dmarc: { result: 'none' } } }))).toBe(true);
  });
  it('asks when a check fails', () => expect(loads(mail({ authenticationResults: failed }))).toBe(false));
});

const LOAD = 'load_external_content';
const TRUST = 'trust_sender';
const offered = () => [LOAD, TRUST].filter((label) => screen.queryByText(new RegExp(label)));
const shownPictures = () => /\ssrc="https:\/\/cdn\.shop\.example\/p\.png"/.test(document.querySelector('iframe')!.getAttribute('srcdoc') ?? '');

describe('the notice about pictures held back', () => {
  it('offers to load them for the one message of a trusted sender whose check failed, under "ask" and "block"', () => {
    for (const externalContentPolicy of ['ask', 'block'] as const) {
      useSettingsStore.setState({ externalContentPolicy });
      expect(readerLoads(mail({ authenticationResults: failed }))).toBe(false);
      expect(offered()).toEqual([LOAD]);
      fireEvent.click(screen.getByText(new RegExp(LOAD)));
      expect(shownPictures()).toBe(true);
      cleanup();
    }
  });

  it('offers no load under "block" for a sender the user doesn\'t trust', () => {
    useSettingsStore.setState({ externalContentPolicy: 'block', trustedSenders: [] });
    readerLoads(mail({ authenticationResults: passed }));
    expect(offered()).toEqual([TRUST]);
    cleanup();
    readerLoads(mail({ authenticationResults: throughService }));
    expect(offered()).toEqual([]);
  });

  it('is the same in a conversation, and one load never covers an attached message\'s body under "block"', () => {
    useSettingsStore.setState({ externalContentPolicy: 'block' });
    const { result } = renderHook(() => useConversationExternalContent());
    const forged = mail({ authenticationResults: failed });
    expect([result.current.isAllowed(forged), result.current.isAllowedUntrusted(forged), result.current.trustSender(forged)]).toEqual([false, false, undefined]);
    expect([result.current.trustHeldBack(forged), result.current.trustHeldBack(mail({ authenticationResults: passed }))]).toEqual([true, false]);
    act(() => result.current.allow('e1'));
    expect([result.current.isAllowed(forged), result.current.isAllowedUntrusted(forged)]).toEqual([true, false]);
  });
});
