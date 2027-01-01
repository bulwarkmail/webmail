// #2702: a conversation mixes mail from several folders, but only the message
// that was opened said where it lived. Each message now shows the folders it
// is in and the labels on it, the way a list row does.
import { Profiler } from 'react';
import { act, fireEvent, render, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { SEARCH_SCOPE_ALL_FOLDERS } from '@/lib/search-scope-folders';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';

vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => ({ enabled: false }), canWopiOpen: () => false }));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
}));
vi.mock('@/components/tour/tour-provider', () => ({
  useTour: () => ({ activeTour: null, startTour: vi.fn(), endTour: vi.fn(), registerStep: vi.fn() }),
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const { ThreadConversationView } = await import('@/components/email/thread-conversation-view');
const { MvConversationCard, MvExpandedConversationCard } = await import('@/components/email/mv-conversation');
const { EmailViewer } = await import('@/components/email/email-viewer');
const { ConversationFolderProvider, ConversationMessageChips } = await import('@/components/email/conversation-message-chips');

const folders = [
  { id: 'inbox', name: 'Inbox', role: 'inbox' },
  { id: 'sent', name: 'Sent Items', role: 'sent' },
  { id: 'archive', name: 'Archive', role: 'archive' },
  { id: 'projects', name: 'Projects', role: null },
] as unknown as Mailbox[];

function mail(
  id: string,
  mailboxIds: Record<string, boolean>,
  keywords: Record<string, boolean> = {},
  extra: Partial<Email> = {},
): Email {
  return {
    id, threadId: 't1', mailboxIds, keywords: { $seen: true, ...keywords },
    from: [{ name: `Sender ${id}`, email: `${id}@t.example` }], to: [{ email: 'me@example.org' }],
    subject: 'Plans', receivedAt: '2026-11-02T10:00:00Z', preview: id, size: 1, hasAttachment: false,
    htmlBody: [], textBody: [], attachments: [], bodyValues: {},
    ...extra,
  } as unknown as Email;
}

function chips(root: HTMLElement) {
  const row = root.querySelector('[data-conversation-message-chips]');
  return {
    folders: [...(row?.querySelectorAll('[data-conversation-folder]') ?? [])].map((el) => el.getAttribute('data-conversation-folder')),
    text: row?.textContent ?? '',
  };
}

const initialSettings = useSettingsStore.getState();

beforeEach(() => {
  useAuthStore.setState({
    activeAccountId: null,
    client: null,
    connectedAccountsRevision: 0,
    getClientForAccount: () => undefined,
  } as never);
  useEmailStore.setState({
    mailboxes: folders,
    accountMailboxes: {},
    accountSharedMailboxes: {},
    viewingAccountId: null,
    selectedMailbox: null,
    isUnifiedView: false,
    crossView: null,
    selectedKeyword: null,
    isScheduledView: false,
    searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS },
    searchMailboxId: '',
  } as never);
  useSettingsStore.setState({
    ...initialSettings,
    emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }],
    showTagChips: true,
  });
});

afterEach(() => {
  useSettingsStore.setState(initialSettings, true);
});

describe('folders and labels on each message of a conversation (#2702)', () => {
  it("names each message's own folder and labels, not the folder the conversation was opened from", () => {
    const sent = mail('m1', { sent: true });
    const archived = mail('m2', { archive: true }, { '$label:work': true });
    const { container } = render(
      <ThreadConversationView
        thread={{ threadId: 't1', emails: [archived, sent], latestEmail: archived } as never}
        emails={[sent, archived]}
        onBack={() => {}}
      />,
    );
    const older = container.querySelector<HTMLElement>('[data-thread-email-id="m1"]')!;
    const newer = container.querySelector<HTMLElement>('[data-thread-email-id="m2"]')!;
    // The role's name, not the server's "Sent Items".
    expect(chips(older)).toMatchObject({ folders: ['sent'], text: expect.stringContaining('mailboxes.sent') });
    expect(chips(newer).folders).toEqual(['archive']);
    expect(within(newer).getByText('Work')).toBeInTheDocument();
    expect(within(older).queryByText('Work')).not.toBeInTheDocument();
  });

  it('hides the labels when the list hides its tag chips, and still shows the folder', () => {
    useSettingsStore.setState({ showTagChips: false, emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] });
    const { container } = render(<MvConversationCard email={mail('m1', { inbox: true }, { '$label:work': true })} timeFormat="24h" />);
    expect(chips(container).folders).toEqual(['inbox']);
    expect(container.textContent).not.toContain('Work');
  });

  it('shows both on an unfolded message', () => {
    const { container } = render(
      <MvExpandedConversationCard email={mail('m1', { archive: true }, { '$label:work': true })} timeFormat="24h" onCollapse={() => {}} />,
    );
    expect(chips(container).folders).toEqual(['archive']);
    expect(within(container).getByText('Work')).toBeInTheDocument();
  });

  it('omits labels when showTags is false, keeping only the folder', () => {
    const { container } = render(
      <ConversationMessageChips email={mail('m1', { inbox: true }, { '$label:work': true })} showTags={false} />,
    );
    expect(chips(container).folders).toEqual(['inbox']);
    expect(container.textContent).not.toContain('Work');
  });

  it('hides the open folder on messages in it and still shows other folders (calm screen)', () => {
    useEmailStore.setState({ selectedMailbox: 'inbox' } as never);
    const inInboxOnly = mail('m1', { inbox: true });
    const inSent = mail('m2', { sent: true });
    const inBoth = mail('m3', { inbox: true, projects: true });
    const { container } = render(
      <ThreadConversationView
        thread={{ threadId: 't1', emails: [inBoth, inSent, inInboxOnly], latestEmail: inBoth } as never}
        emails={[inInboxOnly, inSent, inBoth]}
        onBack={() => {}}
      />,
    );
    expect(chips(container.querySelector<HTMLElement>('[data-thread-email-id="m1"]')!).folders).toEqual([]);
    expect(chips(container.querySelector<HTMLElement>('[data-thread-email-id="m2"]')!).folders).toEqual(['sent']);
    expect(chips(container.querySelector<HTMLElement>('[data-thread-email-id="m3"]')!).folders).toEqual(['projects']);
  });

  it('hides folder chips in aggregate views when all messages share the same folder, and shows them when folders differ', () => {
    useEmailStore.setState({
      selectedMailbox: 'inbox',
      searchQuery: 'plans',
      searchMailboxId: SEARCH_SCOPE_ALL_FOLDERS,
    } as never);
    const sameA = mail('m1', { inbox: true });
    const sameB = mail('m2', { inbox: true });
    const { container, rerender } = render(
      <ConversationFolderProvider emails={[sameA, sameB]}>
        <div data-testid="a"><ConversationMessageChips email={sameA} /></div>
        <div data-testid="b"><ConversationMessageChips email={sameB} /></div>
      </ConversationFolderProvider>,
    );
    expect(container.querySelectorAll('[data-conversation-folder]')).toHaveLength(0);

    const diffB = mail('m2', { sent: true });
    rerender(
      <ConversationFolderProvider emails={[sameA, diffB]}>
        <div data-testid="a"><ConversationMessageChips email={sameA} /></div>
        <div data-testid="b"><ConversationMessageChips email={diffB} /></div>
      </ConversationFolderProvider>,
    );
    expect(chips(container.querySelector<HTMLElement>('[data-testid="a"]')!).folders).toEqual(['inbox']);
    expect(chips(container.querySelector<HTMLElement>('[data-testid="b"]')!).folders).toEqual(['sent']);
  });

  it('names a nested folder by its leaf label and puts the full path in its title', () => {
    const nested = [
      { id: 'work', name: 'Work', role: null, parentId: null },
      { id: 'clients', name: 'Clients', role: null, parentId: 'work' },
    ] as unknown as Mailbox[];
    useEmailStore.setState({ mailboxes: nested } as never);
    const { container } = render(<ConversationMessageChips email={mail('m1', { clients: true })} />);
    const chip = container.querySelector<HTMLElement>('[data-conversation-folder="clients"]')!;
    expect(chip).toBeTruthy();
    expect(chip.textContent).toBe('Clients');
    expect(chip.getAttribute('title')).toBe('Work / Clients');
  });

  it('resolves folders of a shared mailbox opened directly without source stamps', () => {
    const ownClient = { getAccountId: () => 'own-acc' };
    useAuthStore.setState({
      activeAccountId: 'login-a',
      client: ownClient,
      getClientForAccount: (id: string) => (id === 'login-a' ? ownClient : undefined),
    } as never);
    const sharedFolders = [
      { id: 'inbox', name: 'Inbox', role: 'inbox' },
      { id: 'shared-acc:inbox', originalId: 'inbox', name: 'Inbox', role: 'inbox', accountId: 'shared-acc', isShared: true },
      { id: 'shared-acc:sent', originalId: 'sent', name: 'Sent Items', role: 'sent', accountId: 'shared-acc', isShared: true },
    ] as unknown as Mailbox[];
    useEmailStore.setState({ mailboxes: sharedFolders, selectedMailbox: 'shared-acc:inbox' } as never);
    const sharedInbox = mail('m1', { inbox: true });
    const sharedSent = mail('m2', { sent: true });
    const { container } = render(
      <ConversationFolderProvider emails={[sharedInbox, sharedSent]}>
        <div data-testid="in"><ConversationMessageChips email={sharedInbox} /></div>
        <div data-testid="sent"><ConversationMessageChips email={sharedSent} /></div>
      </ConversationFolderProvider>,
    );
    expect(chips(container.querySelector<HTMLElement>('[data-testid="in"]')!).folders).toEqual([]);
    expect(chips(container.querySelector<HTMLElement>('[data-testid="sent"]')!).folders).toEqual(['shared-acc:sent']);
  });

  it('uses each login’s own folders when two accounts share identical folder ids', () => {
    const clientA = { getAccountId: () => 'acc-a' };
    const clientB = { getAccountId: () => 'acc-b' };
    useAuthStore.setState({
      activeAccountId: 'login-a',
      client: clientA,
      getClientForAccount: (id: string) => (id === 'login-a' ? clientA : id === 'login-b' ? clientB : undefined),
    } as never);
    useEmailStore.setState({
      isUnifiedView: true,
      mailboxes: [{ id: 'mb-1', name: 'Account A Custom', role: null, accountId: 'acc-a' }],
      accountMailboxes: {
        'login-b': [{ id: 'mb-1', name: 'Account B Custom', role: null, accountId: 'acc-b' }],
      },
      accountSharedMailboxes: {
        'login-b': [{ id: 'grp:mb-1', originalId: 'mb-1', name: 'Team B Folder', role: null, accountId: 'grp', isShared: true }],
      },
    } as never);
    const fromA = mail('m1', { 'mb-1': true }, {}, { sourceClientAccountId: 'login-a', sourceAccountId: 'acc-a' });
    const fromB = mail('m2', { 'mb-1': true }, {}, { sourceClientAccountId: 'login-b', sourceAccountId: 'acc-b' });
    const fromBShared = mail('m3', { 'mb-1': true }, {}, { sourceClientAccountId: 'login-b', sourceAccountId: 'grp' });
    const { container } = render(
      <ConversationFolderProvider emails={[fromA, fromB, fromBShared]}>
        <div data-testid="a"><ConversationMessageChips email={fromA} /></div>
        <div data-testid="b"><ConversationMessageChips email={fromB} /></div>
        <div data-testid="bs"><ConversationMessageChips email={fromBShared} /></div>
      </ConversationFolderProvider>,
    );
    expect(chips(container.querySelector<HTMLElement>('[data-testid="a"]')!).text).toBe('Account A Custom');
    expect(chips(container.querySelector<HTMLElement>('[data-testid="b"]')!).text).toBe('Account B Custom');
    expect(chips(container.querySelector<HTMLElement>('[data-testid="bs"]')!).text).toBe('Team B Folder');
  });

  it('draws the folder chip once the folder list arrives after the conversation', () => {
    useEmailStore.setState({ mailboxes: [], selectedMailbox: 'inbox' } as never);
    const msg = mail('m1', { sent: true });
    const { container } = render(<ConversationMessageChips email={msg} />);
    expect(chips(container).folders).toEqual([]);

    act(() => {
      useEmailStore.setState({ mailboxes: folders } as never);
    });
    expect(chips(container).folders).toEqual(['sent']);
  });

  it('shows the folder without duplicating labels on the open message in Mountain View, including when folded', () => {
    useSettingsStore.setState({
      interfaceLayout: 'mountain-view',
      markAsReadDelay: -1,
      emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }],
      showTagChips: true,
    });
    useEmailStore.setState({ selectedMailbox: 'inbox', mailboxes: folders } as never);
    const older = mail('m1', { inbox: true }, {}, { receivedAt: '2026-11-01T10:00:00Z' });
    const open = mail('m2', { sent: true }, { '$label:work': true }, {
      receivedAt: '2026-11-02T10:00:00Z',
      textBody: [{ partId: '1', type: 'text/plain' }] as never,
      bodyValues: { '1': { value: 'Hello', isTruncated: false } } as never,
    });
    const { container } = render(
      <EmailViewer
        email={open}
        mailboxes={folders}
        selectedMailbox="inbox"
        currentMailboxRole="inbox"
        mvConversation={[older, open]}
      />,
    );
    const openHeader = container.querySelector<HTMLElement>('[data-mv-open-header]')!;
    expect(chips(openHeader).folders).toEqual(['sent']);
    expect(within(openHeader).queryByText('Work')).not.toBeInTheDocument();

    // Fold the open message: still shows its folder, still omits labels (already under subject).
    fireEvent.click(openHeader);
    const folded = container.querySelector<HTMLElement>('[data-mv-open-folded]')!;
    expect(chips(folded).folders).toEqual(['sent']);
    expect(within(folded).queryByText('Work')).not.toBeInTheDocument();
  });

  it('does not re-render a 50-message conversation on unrelated store or mailbox counter updates', () => {
    useEmailStore.setState({ selectedMailbox: 'inbox', mailboxes: folders } as never);
    const fifty = Array.from({ length: 50 }, (_, i) => mail(`m${i}`, i % 3 === 0 ? { sent: true } : { inbox: true }));
    let renders = 0;
    render(
      <ConversationFolderProvider emails={fifty}>
        <Profiler id="chips-50" onRender={() => { renders += 1; }}>
          {fifty.map((m) => <ConversationMessageChips key={m.id} email={m} />)}
        </Profiler>
      </ConversationFolderProvider>,
    );
    expect(renders).toBe(1);

    // Unread/total counter update produces a new mailboxes array reference.
    act(() => {
      useEmailStore.setState({
        mailboxes: folders.map((f) => ({ ...f, unreadEmails: (f.unreadEmails ?? 0) + 1, totalEmails: (f.totalEmails ?? 0) + 1 })),
        emails: [fifty[0]],
        selectedEmail: fifty[0],
      } as never);
    });
    expect(renders).toBe(1);
  });
});
