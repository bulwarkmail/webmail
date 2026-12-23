// @vitest-environment jsdom
// Every place that shows a message asks for its sender's brand logo the same way: a From domain below
// an organisational one is named for a lookup only when the message's remote content may load.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';

vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({ useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }) }));
vi.mock('@/hooks/use-email-drag', () => ({ useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }) }));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const { EmailViewer } = await import('../email-viewer');
const { ThreadConversationView } = await import('../thread-conversation-view');
const { MvConversationCard, MvExpandedConversationCard } = await import('../mv-conversation');
const { ThreadListItem } = await import('../thread-list-item');
const { ThreadEmailItem } = await import('../thread-email-item');
const { PaletteResultRow } = await import('@/components/global-search/palette-result-row');
const { useConversationExternalContent } = await import('../use-conversation-external-content');
const { remoteContentMayLoad } = await import('@/hooks/use-remote-content-may-load');
const { groupEmailsByThread } = await import('@/lib/thread-utils');
const { useSettingsStore } = await import('@/stores/settings-store');
const { usePolicyStore } = await import('@/stores/policy-store');
const { useFaviconRefreshStore } = await import('@/stores/favicon-refresh-store');
const { DEFAULT_POLICY } = await import('@/lib/admin/types');
const { setNoThirdPartyTraffic } = await import('@/lib/third-party-mode');

const mailboxes = [{ id: 'inbox', name: 'Inbox', role: 'inbox', parentId: null, myRights: { mayAddItems: true } }] as unknown as Mailbox[];

let n = 0;
/** A mail from a name of its own below shop.example, DMARC passed on receipt, with one remote picture. */
function mail(overrides: Record<string, unknown> = {}): Email {
  const label = `r${++n}`;
  return {
    id: `e-${label}`, blobId: `b-${label}`, threadId: `t-${label}`, mailboxIds: { inbox: true }, keywords: { $seen: true },
    from: [{ name: 'Shop', email: `news@${label}.shop.example` }], to: [{ email: 'me@example.org' }],
    subject: 's', receivedAt: '2026-01-01T00:00:00Z', size: 1, preview: 'hi', hasAttachment: false,
    authenticationResults: { spf: { result: 'pass', domain: `${label}.shop.example` }, dkim: { result: 'pass', domain: 'shop.example' }, dmarc: { result: 'pass', domain: `${label}.shop.example`, policy: 'reject' } },
    authenticationResultsOnReceipt: true,
    htmlBody: [{ partId: '1', type: 'text/html' }], textBody: [], attachments: [],
    bodyValues: { 1: { value: `<p>Hi</p><img src="https://cdn.shop.example/${label}.png">` } }, ...overrides,
  } as unknown as Email;
}
const from = (email: Email) => email.from![0].email!;
const domainOf = (email: Email) => from(email).split('@')[1];

const reader = (email: Email) => (
  <EmailViewer email={email} isLoading={false} mailboxes={mailboxes} selectedMailbox="inbox" currentMailboxRole="inbox" onReply={() => {}} />
);
const views: Record<string, (email: Email) => React.ReactElement> = {
  'the reader': reader,
  'the phone\'s conversation': (email) => (
    <ThreadConversationView thread={{ threadId: email.threadId, emails: [email], latestEmail: email } as never} emails={[email]} onBack={() => {}} />
  ),
  'an unfolded message of the reader\'s conversation': (email) => <MvExpandedConversationCard email={email} timeFormat="24h" onCollapse={() => {}} />,
  'a folded message of the reader\'s conversation': (email) => <MvConversationCard email={email} timeFormat="24h" />,
  'a list row': (email) => <ThreadListItem thread={groupEmailsByThread([email])[0]} isExpanded={false} onToggleExpand={() => {}} onEmailSelect={() => {}} />,
  'a message under its list row': (email) => <ThreadEmailItem email={email} onClick={() => {}} />,
  'a search result': (email) => <PaletteResultRow hit={{ kind: 'mail', id: email.id, title: 's', email } as never} onOpen={() => {}} />,
};

const badgeRequests = vi.fn();
/** What the page asks /api/bimi: the logos on screen, and what the badge fetched. */
const asked = () => [
  ...[...document.querySelectorAll('img')].map((img) => img.getAttribute('src') ?? ''),
  ...badgeRequests.mock.calls.map(([url]) => String(url)),
].filter((url) => url.startsWith('/api/bimi')).map((url) => url.replace('&format=json', ''));

const settingsAtStart = useSettingsStore.getState();
beforeEach(() => {
  badgeRequests.mockReset();
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    badgeRequests(url);
    return new Response(JSON.stringify({ status: 'none' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }));
  setNoThirdPartyTraffic(false);
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY } });
  useFaviconRefreshStore.getState().refresh();
  useFaviconRefreshStore.setState({ refreshedAt: 0 });
  useSettingsStore.setState({ externalContentPolicy: 'ask', trustedSenders: [], trustedSendersAddressBook: false, senderFavicons: true, density: 'regular' });
});
afterEach(() => { cleanup(); useSettingsStore.setState(settingsAtStart, true); });

describe.each(Object.entries(views))('the brand logo in %s', (_name, view) => {
  it('is asked for without naming the From domain for a lookup while remote content is held back', () => {
    for (const externalContentPolicy of ['ask', 'block'] as const) {
      useSettingsStore.setState({ externalContentPolicy });
      const email = mail();
      render(view(email));
      expect([...new Set(asked())]).toEqual([`/api/bimi?domain=${domainOf(email)}`]);
      cleanup();
      badgeRequests.mockReset();
    }
  });

  it('is looked up at the From domain itself for a trusted sender, or when the policy lets everything load', () => {
    const trusted = mail();
    useSettingsStore.setState({ externalContentPolicy: 'block', trustedSenders: [from(trusted)] });
    render(view(trusted));
    expect([...new Set(asked())]).toEqual([`/api/bimi?domain=${domainOf(trusted)}&exact=1`]);
    cleanup();
    badgeRequests.mockReset();
    useSettingsStore.setState({ externalContentPolicy: 'allow', trustedSenders: [] });
    const any = mail();
    render(view(any));
    expect([...new Set(asked())]).toEqual([`/api/bimi?domain=${domainOf(any)}&exact=1`]);
  });

  it('is not looked up there where the organisation keeps remote content off', () => {
    const email = mail();
    useSettingsStore.setState({ externalContentPolicy: 'allow', trustedSenders: [from(email)] });
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, restrictions: { externalContentPolicy: { locked: true, value: 'block' } } } as never });
    render(view(email));
    expect([...new Set(asked())]).toEqual([`/api/bimi?domain=${domainOf(email)}`]);
  });
});

describe('after the pictures of a message were loaded', () => {
  const load = () => fireEvent.click(screen.getByText(/load_external_content/));

  it.each(['the reader', 'the phone\'s conversation', 'an unfolded message of the reader\'s conversation'])('the From domain itself is asked in %s', async (name) => {
    const email = mail();
    render(views[name](email));
    expect(asked().some((url) => url.includes('exact'))).toBe(false);
    load();
    // The logo on screen, and the badge where the header has one.
    const exact = `/api/bimi?domain=${domainOf(email)}&exact=1`;
    expect([...document.querySelectorAll('img')].map((img) => img.getAttribute('src'))).toContain(exact);
    if (name !== 'the phone\'s conversation') await waitFor(() => expect(badgeRequests.mock.calls.map(([url]) => url)).toContain(`${exact}&format=json`));
  });

  it('the next message in the reader is asked for like any other, from its first draw on', () => {
    const written: string[] = [];
    const setAttribute = Element.prototype.setAttribute;
    const spy = vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (this: Element, name: string, value: string) {
      if (name === 'src') written.push(String(value));
      return setAttribute.call(this, name, value);
    });
    try {
      const { rerender } = render(reader(mail()));
      load();
      const next = mail();
      rerender(reader(next));
      expect([...new Set(written.filter((url) => url.includes(domainOf(next))))]).toEqual([`/api/bimi?domain=${domainOf(next)}`]);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('the rule for a message that isn\'t open', () => {
  const passed = { spf: { result: 'pass', domain: 'shop.example' }, dkim: { result: 'pass', domain: 'shop.example' }, dmarc: { result: 'pass', policy: 'reject' } };
  const failed = { spf: { result: 'pass', domain: 'other.example' }, dkim: { result: 'none' }, dmarc: { result: 'fail', policy: 'none' } };

  it('is the one an open conversation goes by', () => {
    const outcomes: boolean[] = [];
    for (const externalContentPolicy of ['allow', 'ask', 'block'] as const) {
      for (const trusted of [true, false]) {
        for (const authenticationResults of [passed, failed, undefined]) {
          const email = mail({ from: [{ email: 'News@shop.example' }], authenticationResults });
          useSettingsStore.setState({ externalContentPolicy, trustedSenders: trusted ? ['news@shop.example'] : [] });
          let open: boolean | undefined;
          function Open() { open = useConversationExternalContent().isAllowed(email); return null; }
          render(<Open />);
          expect([externalContentPolicy, trusted, remoteContentMayLoad(email)]).toEqual([externalContentPolicy, trusted, open]);
          outcomes.push(open!);
          cleanup();
        }
      }
    }
    expect([outcomes.includes(true), outcomes.includes(false)]).toEqual([true, true]);
  });
});
