import React, { Suspense, lazy } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { forgetEmailPrefetches } from '@/lib/email-prefetch';
import { emailKeyFor } from '@/lib/thread-utils';

// The default layout's reading pane shows the open message's conversation, on
// every layout but a phone's, and j / k go on from the last message opened.

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
type ViewerProps = {
  email?: { id: string } | null;
  mvConversation?: { id: string }[];
  mvConversationPending?: boolean;
  conversationPane?: boolean;
  onMarkAsSpam?: () => void;
  onUndoSpam?: () => void;
};
// What the reader was drawn with, render by render: message, conversation, waiting.
const readerDraws = vi.hoisted(() => [] as string[]);
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ email, mvConversation, mvConversationPending, conversationPane, onMarkAsSpam, onUndoSpam }: ViewerProps) => {
    const conversation = mvConversation ? mvConversation.map((e) => e.id).join(',') : 'no conversation';
    readerDraws.push(`${email?.id ?? '-'} ${conversation}${mvConversationPending ? ' waiting' : ''}`);
    return (
      <div data-testid="reader" data-pane={conversationPane ? 'conversation' : 'message'}>
        {conversation}
        <button type="button" data-testid="reader-spam" onClick={() => onMarkAsSpam?.()}>Report spam</button>
        <button type="button" data-testid="reader-not-spam" onClick={() => onUndoSpam?.()}>Not spam</button>
      </div>
    );
  },
}));
vi.mock('@/components/email/email-composer', () => ({ EmailComposer: () => null }));
vi.mock('@/components/layout/sidebar', () => ({ Sidebar: () => null }));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/layout/mobile-header', () => ({ MobileHeader: () => null }));
vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/layout/mv-side-panel', () => ({ MvSidePanel: () => null }));
vi.mock('@/components/email/message-list-tabs', () => ({ useMessageListPanelProps: (id: string) => ({ id }), MessageListTabs: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => <input aria-label="stub search field" data-search-input /> }));
vi.mock('@/components/tour/tour-provider', () => ({ useTour: () => ({ activeTour: null, registerStep: vi.fn() }) }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }) }));
vi.mock('@/hooks/use-identity-sync', () => ({ useIdentitySync: () => {} }));
vi.mock('@/hooks/use-pro-multi-account-identities', () => ({ useProMultiAccountIdentities: () => [] }));
vi.mock('@/hooks/use-pro-multi-account-mailboxes', () => ({ useProMultiAccountMailboxes: () => {} }));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => null, canWopiOpen: () => false }));
vi.mock('@/hooks/use-browser-navigation', () => ({ useBrowserNavigation: () => {} }));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
  useIsDesktop: () => true,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));
vi.mock('@/components/email/email-list', () => ({ EmailList: () => <div>message list</div> }));

const { MailApp } = await import('../mail-app');

function mailbox(id: string, role: string): Mailbox {
  return {
    id, name: role, role, sortOrder: 0, totalEmails: 3, unreadEmails: 0, totalThreads: 3, unreadThreads: 0, isSubscribed: true,
  } as Mailbox;
}
const folders = [
  mailbox('inbox', 'inbox'), mailbox('archive', 'archive'), mailbox('trash', 'trash'),
  mailbox('junk', 'junk'), mailbox('work', ''),
];
const row = (id: string, minute: number, mailboxIds: Record<string, boolean> = { inbox: true }) => ({
  id, threadId: `t-${id}`, subject: id, receivedAt: new Date(Date.UTC(2026, 9, 31, 10, minute)).toISOString(),
  keywords: { $seen: true }, mailboxIds,
}) as unknown as Email;
const inbox = () => [row('m1', 30), row('m2', 20), row('m3', 10)];

let client: Record<string, ReturnType<typeof vi.fn> | (() => unknown)>;
let fetchEmailContent: ReturnType<typeof vi.fn>;
// Every message the store had open, in order.
let opened: (string | null)[];
let unsubscribe: () => void;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  forgetEmailPrefetches();
  client = {
    getAccountId: () => 'acc', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getMailboxes: vi.fn().mockResolvedValue(folders),
    getThread: vi.fn(async (threadId: string) => ({ id: threadId, emailIds: [threadId.slice(2)] })),
    getEmail: vi.fn(async (id: string) => ({ ...inbox().find((e) => e.id === id)!, bodyValues: {} })),
    moveEmail: vi.fn().mockResolvedValue(undefined),
    moveToTrash: vi.fn().mockResolvedValue(undefined),
    markAsRead: vi.fn().mockResolvedValue(undefined),
    markAsSpam: vi.fn().mockResolvedValue(undefined),
    undoSpam: vi.fn().mockResolvedValue(undefined),
    removeEmailsFromMailbox: vi.fn().mockResolvedValue(undefined),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({
    enableUnifiedMailbox: false, interfaceLayout: 'default', mailLayout: 'focus', archiveMode: 'single',
    deleteAction: 'trash', returnToListAfterAction: true, confirmArchive: false, confirmDelete: false,
    singleKeyShortcuts: true,
  } as never);
  // The reader's own body fetch (rethrow) gets the message it has open; other callers get nothing, as before.
  fetchEmailContent = vi.fn(async (_client: unknown, id: string, _owner?: string, options?: { rethrow?: boolean }) => { if (!options?.rethrow) return undefined; const { emails, selectedEmail } = useEmailStore.getState(); const known = emails.find((e) => e.id === id) ?? (selectedEmail?.id === id ? selectedEmail : undefined); return known ? { ...known, bodyValues: {} } : null; });
  const emails = inbox();
  useEmailStore.setState({
    emails, selectedEmail: emails[0], selectedMailbox: 'inbox', selectedKeyword: null, mailboxes: folders,
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    selectedEmailKeys: new Set(), unreadSection: null,
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
    fetchEmailContent,
  } as never);
  opened = [];
  readerDraws.length = 0;
  unsubscribe = useEmailStore.subscribe((state, prev) => {
    if (state.selectedEmail !== prev.selectedEmail) opened.push(state.selectedEmail?.id ?? null);
  });
});
afterEach(() => {
  unsubscribe();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const selectedId = () => useEmailStore.getState().selectedEmail?.id ?? null;
const press = (key: string) => act(() => { fireEvent.keyDown(window, { key }); });

describe('The reading pane in the default layout', () => {
  beforeEach(() => {
    useSettingsStore.setState({ interfaceLayout: 'default', mailLayout: 'split', disableThreading: false, showConversationInReader: true } as never);
    client.getThread = vi.fn(async (threadId: string) => ({
      id: threadId, emailIds: threadId === 't-m1' ? ['m0', 'm1'] : [threadId.slice(2)],
    }));
    client.getSomeEmails = vi.fn(async (ids: string[]) => ids.map((id) => (id === 'm0'
      ? { ...row('m0', 0), threadId: 't-m1', mailboxIds: { sent: true } }
      : { ...inbox().find((e) => e.id === id)!, threadId: 't-m1' })));
  });

  it('shows the whole conversation of the open message', async () => {
    render(<MailApp />);
    const reader = await screen.findByTestId('reader', {}, { timeout: 5000 });
    expect(reader).toHaveAttribute('data-pane', 'conversation');
    await waitFor(() => expect(reader).toHaveTextContent('m0,m1'));
  });

  it('opens a message with its conversation at once, in one draw', async () => {
    useEmailStore.setState({ selectedEmail: inbox()[1], listRows: null } as never);
    render(<MailApp />);
    const reader = await screen.findByTestId('reader', {}, { timeout: 5000 });
    await waitFor(() => expect(reader).toHaveTextContent('no conversation'));
    readerDraws.length = 0;
    await press('k');
    await waitFor(() => expect(selectedId()).toBe('m1'));
    await waitFor(() => expect(reader).toHaveTextContent('m0,m1'));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    // The open brought the conversation with the message; fetching it again
    // after the open drew the whole mail view once more.
    expect(readerDraws.filter((draw) => draw.startsWith('m1 '))).toEqual(['m1 m0,m1']);
  });

  it('opens a message the list counts as alone in its thread with one request', async () => {
    // The page's thread counts (Thread/get rides on the list query) say m2 is
    // alone, so there is no conversation to ask for; m3's thread is unknown.
    useEmailStore.setState({ threadEmailCounts: new Map([['t-m2', 1]]) } as never);
    client.getEmail = vi.fn(async (id: string) => ({ ...inbox().find((e) => e.id === id)!, bodyValues: {} }));
    render(<MailApp />);
    const reader = await screen.findByTestId('reader', {}, { timeout: 5000 });
    await waitFor(() => expect(reader).toHaveTextContent('m0,m1'));
    await press('j');
    await waitFor(() => expect(selectedId()).toBe('m2'));
    await waitFor(() => expect(reader).toHaveTextContent('no conversation'));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect((client.getThread as ReturnType<typeof vi.fn>).mock.calls.map(([id]) => id)).not.toContain('t-m2');
    await press('j');
    await waitFor(() => expect(selectedId()).toBe('m3'));
    await waitFor(() => expect((client.getThread as ReturnType<typeof vi.fn>).mock.calls.map(([id]) => id)).toContain('t-m3'));
  });

  it('shows a linked message with its conversation, not alone first', async () => {
    useEmailStore.setState({ selectedEmail: null } as never);
    fetchEmailContent.mockImplementation(async (_client: unknown, id: string, _owner?: string, options?: { select?: boolean }) => {
      const email = { ...inbox().find((e) => e.id === id)!, bodyValues: {} };
      if (options?.select !== false) useEmailStore.setState({ selectedEmail: email } as never);
      return email;
    });
    render(<MailApp linkSegments={['message', 'm1']} />);
    const reader = await screen.findByTestId('reader', {}, { timeout: 5000 });
    await waitFor(() => expect(reader).toHaveTextContent('m0,m1'), { timeout: 5000 });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(readerDraws.filter((draw) => draw.startsWith('m1 ') && draw !== 'm1 m0,m1')).toEqual([]);
  });

  it('shows the message alone with "Show emails as individual messages"', async () => {
    useSettingsStore.setState({ disableThreading: true } as never);
    render(<MailApp />);
    const reader = await screen.findByTestId('reader', {}, { timeout: 5000 });
    expect(reader).toHaveAttribute('data-pane', 'message');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(reader).toHaveTextContent('no conversation');
    expect(client.getThread).not.toHaveBeenCalled();
  });

  it('shows the message alone with "Show the whole conversation" off', async () => {
    useSettingsStore.setState({ showConversationInReader: false } as never);
    render(<MailApp />);
    const reader = await screen.findByTestId('reader', {}, { timeout: 5000 });
    expect(reader).toHaveAttribute('data-pane', 'message');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(reader).toHaveTextContent('no conversation');
    expect(client.getThread).not.toHaveBeenCalled();
  });

  it('shows the message alone in Mountain View too with it off', async () => {
    useSettingsStore.setState({ interfaceLayout: 'mountain-view', mailLayout: 'focus' } as never);
    const { unmount } = render(<MailApp />);
    const withConversation = await screen.findByTestId('reader', {}, { timeout: 5000 });
    await waitFor(() => expect(withConversation).toHaveTextContent('m0,m1'));
    unmount();
    (client.getThread as ReturnType<typeof vi.fn>).mockClear();

    useSettingsStore.setState({ showConversationInReader: false } as never);
    render(<MailApp />);
    const reader = await screen.findByTestId('reader', {}, { timeout: 5000 });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(reader).toHaveTextContent('no conversation');
    expect(client.getThread).not.toHaveBeenCalled();
  });

  it('unfolds the conversation in the list with x when the reader shows one message', async () => {
    useSettingsStore.setState({ showConversationInReader: false } as never);
    useEmailStore.setState({ expandedThreadIds: new Set(), fetchThreadEmails: vi.fn().mockResolvedValue(undefined) } as never);
    render(<MailApp />);
    await screen.findByTestId('reader', {}, { timeout: 5000 });
    await press('x');
    expect([...useEmailStore.getState().expandedThreadIds]).toEqual(['t-m1']);
  });

  it('does not unfold the conversation in the list with x', async () => {
    useEmailStore.setState({ expandedThreadIds: new Set(), fetchThreadEmails: vi.fn().mockResolvedValue(undefined) } as never);
    render(<MailApp />);
    await screen.findByTestId('reader', {}, { timeout: 5000 });
    await press('x');
    expect(useEmailStore.getState().expandedThreadIds.size).toBe(0);
  });
});

describe('j and k after Escape', () => {
  beforeEach(() => {
    useSettingsStore.setState({ interfaceLayout: 'default', mailLayout: 'split' } as never);
    useEmailStore.setState({ listRows: null } as never);
  });

  it('j opens the message after the one that was open, not the first', async () => {
    render(<MailApp />);
    await screen.findByTestId('reader', {}, { timeout: 5000 });
    await press('j');
    await waitFor(() => expect(selectedId()).toBe('m2'));
    await press('Escape');
    await waitFor(() => expect(selectedId()).toBeNull());
    await press('j');
    await waitFor(() => expect(selectedId()).toBe('m3'));
  });

  it('k opens the message before it', async () => {
    useEmailStore.setState({ selectedEmail: inbox()[2] } as never);
    render(<MailApp />);
    await screen.findByTestId('reader', {}, { timeout: 5000 });
    await press('Escape');
    await waitFor(() => expect(selectedId()).toBeNull());
    await press('k');
    await waitFor(() => expect(selectedId()).toBe('m2'));
  });

  it('steps by conversation, in the order of the list', async () => {
    useEmailStore.setState({
      listRows: [{ key: 'm1', members: ['m1', 'm3'] }, { key: 'm2', members: ['m2'] }],
    } as never);
    render(<MailApp />);
    await screen.findByTestId('reader', {}, { timeout: 5000 });
    await press('j');
    await waitFor(() => expect(selectedId()).toBe('m2'));
    await press('j');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(selectedId()).toBe('m2');
    await press('k');
    await waitFor(() => expect(selectedId()).toBe('m1'));
  });
});

describe('Report spam in reader toolbar of an open conversation (#2178)', () => {
  const realBatchMarkAsSpam = useEmailStore.getState().batchMarkAsSpam;
  const realMarkAsSpam = useEmailStore.getState().markAsSpam;
  afterEach(() => {
    useEmailStore.setState({ batchMarkAsSpam: realBatchMarkAsSpam, markAsSpam: realMarkAsSpam });
  });

  it('moves all conversation messages in the folder to Spam, not just the newest', async () => {
    useSettingsStore.setState({ interfaceLayout: 'default', mailLayout: 'split', disableThreading: false, showConversationInReader: true } as never);
    const batchMarkAsSpam = vi.fn().mockResolvedValue(true);
    const markAsSpam = vi.fn().mockResolvedValue(true);
    const msg1 = { ...row('m1', 30), threadId: 't-shared' };
    const msg2 = { ...row('m2', 20), threadId: 't-shared' };
    useEmailStore.setState({
      emails: [msg1, msg2],
      selectedEmail: msg1,
      selectedMailbox: 'inbox',
      batchMarkAsSpam,
      markAsSpam,
    } as never);
    render(<MailApp />);
    const spamBtn = await screen.findByTestId('reader-spam', {}, { timeout: 5000 });
    fireEvent.click(spamBtn);
    await waitFor(() => expect(batchMarkAsSpam).toHaveBeenCalledTimes(1));
    expect(batchMarkAsSpam).toHaveBeenCalledWith(client, ['m1', 'm2'], new Set(['m1', 'm2']));
    expect(markAsSpam).not.toHaveBeenCalled();
  });

  it('targets only the clicked account conversation in Unified Inbox when another account shares an email id', async () => {
    useSettingsStore.setState({ interfaceLayout: 'default', mailLayout: 'split', disableThreading: false, showConversationInReader: true } as never);
    const clientA = {
      ...client,
      getAccountId: () => 'acc-a',
      markAsSpam: vi.fn().mockResolvedValue(undefined),
    };
    const clientB = {
      ...client,
      getAccountId: () => 'acc-b',
      getUsername: () => 'b@example.org',
      markAsSpam: vi.fn().mockResolvedValue(undefined),
    };
    useAuthStore.setState({
      client: clientA as never,
      activeAccountId: 'login-a',
      getClientForAccount: (id: string) => (id === 'login-a' ? clientA : id === 'login-b' ? clientB : undefined) as never,
      getAllConnectedClients: () => new Map([['login-a', clientA], ['login-b', clientB]]) as never,
    });
    const foldersA = [mailbox('inbox', 'inbox'), mailbox('junk', 'junk')].map((m) => ({ ...m, accountId: 'acc-a' }));
    const foldersB = [mailbox('inbox', 'inbox'), mailbox('junk', 'junk')].map((m) => ({ ...m, accountId: 'acc-b' }));
    const a1 = { ...row('m1', 30), threadId: 't-a', sourceClientAccountId: 'login-a', sourceAccountId: 'acc-a', bodyValues: {} } as Email;
    const a2 = { ...row('m2', 20), threadId: 't-a', sourceClientAccountId: 'login-a', sourceAccountId: 'acc-a', bodyValues: {} } as Email;
    const b1 = { ...row('m1', 25), threadId: 't-b', sourceClientAccountId: 'login-b', sourceAccountId: 'acc-b', bodyValues: {} } as Email;
    useEmailStore.setState({
      isUnifiedView: true,
      unifiedRole: 'inbox',
      selectedMailbox: '__unified_inbox__',
      mailboxes: foldersA,
      accountMailboxes: { 'login-a|acc-a': foldersA, 'login-b|acc-b': foldersB },
      emails: [a1, b1, a2],
      selectedEmail: a1,
      selectedEmailKeys: new Set(),
    } as never);

    render(<MailApp />);
    const spamBtn = await screen.findByTestId('reader-spam', {}, { timeout: 5000 });
    fireEvent.click(spamBtn);

    await waitFor(() => expect(clientA.markAsSpam).toHaveBeenCalledTimes(2));
    expect(clientA.markAsSpam).toHaveBeenCalledWith('m1', 'acc-a', false);
    expect(clientA.markAsSpam).toHaveBeenCalledWith('m2', 'acc-a', false);
    expect(clientB.markAsSpam).not.toHaveBeenCalled();
    expect(useEmailStore.getState().emails.map(emailKeyFor)).toEqual([emailKeyFor(b1)]);
  });

  it('does not hijack Report spam on the open conversation to another account\'s ticked namesake', async () => {
    useSettingsStore.setState({ interfaceLayout: 'mountain-view', mailLayout: 'split', disableThreading: false, showConversationInReader: true } as never);
    const clientA = {
      ...client,
      getAccountId: () => 'acc-a',
      markAsSpam: vi.fn().mockResolvedValue(undefined),
    };
    const clientB = {
      ...client,
      getAccountId: () => 'acc-b',
      getUsername: () => 'b@example.org',
      markAsSpam: vi.fn().mockResolvedValue(undefined),
    };
    useAuthStore.setState({
      client: clientA as never,
      activeAccountId: 'login-a',
      getClientForAccount: (id: string) => (id === 'login-a' ? clientA : id === 'login-b' ? clientB : undefined) as never,
      getAllConnectedClients: () => new Map([['login-a', clientA], ['login-b', clientB]]) as never,
    });
    const foldersA = [mailbox('inbox', 'inbox'), mailbox('junk', 'junk')].map((m) => ({ ...m, accountId: 'acc-a' }));
    const foldersB = [mailbox('inbox', 'inbox'), mailbox('junk', 'junk')].map((m) => ({ ...m, accountId: 'acc-b' }));
    const a1 = { ...row('m1', 30), threadId: 't-a', sourceClientAccountId: 'login-a', sourceAccountId: 'acc-a', bodyValues: {} } as Email;
    const a2 = { ...row('m2', 20), threadId: 't-a', sourceClientAccountId: 'login-a', sourceAccountId: 'acc-a', bodyValues: {} } as Email;
    const b1 = { ...row('m1', 25), threadId: 't-b', sourceClientAccountId: 'login-b', sourceAccountId: 'acc-b', bodyValues: {} } as Email;
    useEmailStore.setState({
      isUnifiedView: true,
      unifiedRole: 'inbox',
      selectedMailbox: '__unified_inbox__',
      mailboxes: foldersA,
      accountMailboxes: { 'login-a|acc-a': foldersA, 'login-b|acc-b': foldersB },
      emails: [a1, b1, a2],
      selectedEmail: a1,
      selectedEmailKeys: new Set([emailKeyFor(b1)]),
    } as never);

    render(<MailApp />);
    const spamBtn = await screen.findByTestId('reader-spam', {}, { timeout: 5000 });
    fireEvent.click(spamBtn);

    await waitFor(() => expect(clientA.markAsSpam).toHaveBeenCalledTimes(2));
    expect(clientB.markAsSpam).not.toHaveBeenCalled();
    expect(useEmailStore.getState().emails.map(emailKeyFor)).toEqual([emailKeyFor(b1)]);
    expect(useEmailStore.getState().selectedEmailKeys).toEqual(new Set([emailKeyFor(b1)]));
  });
});
