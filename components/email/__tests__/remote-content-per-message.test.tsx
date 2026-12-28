// @vitest-environment jsdom
// Loading the remote content of one message lets nothing through for another: the reader stays mounted
// from message to message, and two accounts can have a message with the same id.
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { emailKeyFor } from '@/lib/thread-utils';

vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({ useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }) }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
const { EmailViewer } = await import('../email-viewer');
const { useConversationExternalContent } = await import('../use-conversation-external-content');
const { useSettingsStore } = await import('@/stores/settings-store');

const mail = (id: string, picture: string, overrides: Record<string, unknown> = {}) => ({
  id, threadId: `t-${id}`, mailboxIds: { inbox: true }, keywords: { $seen: true }, size: 1, preview: 'hi', hasAttachment: false,
  from: [{ name: 'News', email: 'news@shop.example' }], to: [{ email: 'me@example.org' }], subject: 's', receivedAt: '2026-01-01T00:00:00Z',
  htmlBody: [{ partId: '1', type: 'text/html' }], textBody: [], attachments: [],
  bodyValues: { 1: { value: `<p>Hi</p><img src="https://cdn.shop.example/${picture}.png">` } }, ...overrides,
}) as unknown as Email;
const reader = (email: Email) => <EmailViewer email={email} isLoading={false} mailboxes={[]} selectedMailbox="inbox" currentMailboxRole="inbox" onReply={() => {}} />;
const load = () => fireEvent.click(screen.getByText(/load_external_content/));

/** Every body the reader handed to the page, drawn over or not. */
let bodies: string[] = [];
const loaded = (picture: string) => bodies.some((body) => body.includes(` src="https://cdn.shop.example/${picture}.png"`));

const settingsAtStart = useSettingsStore.getState();
beforeEach(() => {
  bodies = [];
  const setAttribute = Element.prototype.setAttribute;
  vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (this: Element, name: string, value: string) {
    if (name.toLowerCase() === 'srcdoc') bodies.push(String(value));
    return setAttribute.call(this, name, value);
  });
  useSettingsStore.setState({ externalContentPolicy: 'ask', trustedSenders: [] });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); useSettingsStore.setState(settingsAtStart, true); });

describe('remote content loaded for one message', () => {
  it('stays with it when the reader shows the next one, from the first draw on', () => {
    const { rerender } = render(reader(mail('e1', 'one')));
    expect(loaded('one')).toBe(false);
    load();
    expect(loaded('one')).toBe(true);
    rerender(reader(mail('e2', 'two')));
    expect([bodies.some((body) => body.includes('Hi')), loaded('two')]).toEqual([true, false]);
    // Opened again, the first one asks again.
    bodies = [];
    rerender(reader(mail('e1', 'one')));
    expect(loaded('one')).toBe(false);
    load();
    expect(loaded('one')).toBe(true);
  });

  it('is not loaded for another account\'s message with the same id, in the reader and in a conversation', () => {
    const mine = mail('e1', 'one'), other = mail('e1', 'other', { sourceAccountId: 'shared', sourceClientAccountId: 'work' });
    const { rerender } = render(reader(mine));
    load();
    rerender(reader(other));
    expect(loaded('other')).toBe(false);

    const { result } = renderHook(() => useConversationExternalContent());
    act(() => result.current.allow(emailKeyFor(mine)));
    expect([mine, other].map((email) => result.current.isAllowed(email))).toEqual([true, false]);
  });
});
