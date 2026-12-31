import React, { Suspense, lazy } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CROSS_VIEW_IDS, UNIFIED_MAILBOX_IDS, type Email, type Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { usePolicyStore } from '@/stores/policy-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { useUIStore } from '@/stores/ui-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { forgetEmailPrefetches } from '@/lib/email-prefetch';
import { resetDesktopCommands, runDesktopCommand } from '@/lib/desktop/commands';
import { useMoveDialogStore } from '@/components/email/move-to-dialog';
import { ReaderOpenFailure } from '@/components/email/reader-open-failure';

// Which pane shows on a phone, a compact desktop and a computer after each
// way of moving around the mail page, and what the single keys do.

const device = vi.hoisted(() => ({ current: { isMobile: false, isCompact: false }, splitFits: true }));
const seen = vi.hoisted(() => ({
  viewer: null as Record<string, unknown> | null,
  list: null as Record<string, unknown> | null,
  conversation: null as Record<string, unknown> | null,
  composer: null as Record<string, unknown> | null,
  composerMode: null as string | null,
  moving: null as string[] | null,
}));

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
vi.mock('@/components/email/email-composer', () => ({
  EmailComposer: (props: Record<string, unknown>) => {
    seen.composer = props;
    seen.composerMode = String(props.mode);
    return <div data-testid="composer" />;
  },
}));
vi.mock('@/components/email/thread-conversation-view', () => ({
  ThreadConversationView: (props: Record<string, unknown>) => {
    seen.conversation = props;
    return <div data-testid="thread">{(props.thread as { threadId: string }).threadId}</div>;
  },
}));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: (props: Record<string, unknown>) => {
    seen.viewer = props;
    return <div data-testid="reader">{(props.email as Email | null)?.id ?? 'empty'}</div>;
  },
}));
vi.mock('@/components/email/email-list', () => ({
  EmailList: (props: Record<string, unknown>) => {
    seen.list = props;
    return <div>message list</div>;
  },
}));
vi.mock('@/components/layout/sidebar', () => ({
  Sidebar: (props: {
    onMailboxSelect: (id: string) => void;
    onTagSelect: (id: string | null) => void;
    onAccountMailboxSelect: (account: string | null, id: string) => void;
    onOpenSavedSearch: (search: { id: string; name: string; query: string; mailboxId: string; filters: object }) => void;
  }) => (
    <div>
      <button onClick={() => props.onMailboxSelect('archive')}>stub folder</button>
      <button onClick={() => props.onTagSelect('red')}>stub tag</button>
      <button onClick={() => props.onAccountMailboxSelect(null, 'archive')}>stub account folder</button>
      <button onClick={() => props.onOpenSavedSearch({ id: 's1', name: 'Invoices', query: 'invoice', mailboxId: '', filters: { ...DEFAULT_SEARCH_FILTERS } })}>stub saved search</button>
    </div>
  ),
}));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/layout/mobile-header', () => ({ MobileHeader: ({ title }: { title: string }) => <div data-testid="phone-title">{title}</div> }));
vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/email/message-list-tabs', () => ({ useMessageListPanelProps: (id: string) => ({ id }), MessageListTabs: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => null }));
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
  useDeviceDetection: () => ({ ...device.current, isTablet: false, isDesktop: !device.current.isMobile }),
  useMediaQuery: () => false,
  useIsDesktop: () => !device.current.isMobile,
  atLeast: (px: number) => `(min-width: ${px}px)`,
  PHONE_BELOW: 768,
}));
vi.mock('@/components/email/move-to-dialog', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  MoveToDialog: ({ emails }: { emails: Email[] }) => { seen.moving = emails.map((e) => e.id); return null; },
}));
vi.mock('@/hooks/use-split-panes-fit', () => ({ useSplitPanesFit: () => device.splitFits }));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));

const { MailApp } = await import('../mail-app');

const folder = (id: string, role: string) => ({ id, name: id, role, totalEmails: 3, unreadEmails: 1 }) as Mailbox;
const folders = [folder('inbox', 'inbox'), folder('archive', 'archive'), folder('trash', 'trash')];
const message = (id: string, minute: number, seen = true): Email => ({
  id, threadId: `t-${id}`, subject: id, size: 1,
  receivedAt: new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString(),
  from: [{ email: 'ann@example.org' }], keywords: seen ? { $seen: true } : {}, mailboxIds: { inbox: true },
} as unknown as Email);

let client: Record<string, unknown>;
let toggleStar: ReturnType<typeof vi.fn>;
let deleteEmail: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  forgetEmailPrefetches();
  device.current = { isMobile: false, isCompact: false };
  device.splitFits = true;
  seen.viewer = null;
  seen.list = null;
  seen.conversation = null;
  seen.composer = null;
  seen.composerMode = null;
  client = {
    getAccountId: () => 'acc', getUsername: () => 'me@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getEmail: vi.fn(async (id: string) => ({ ...message(id, 0), bodyValues: {} })),
    markAsRead: vi.fn().mockResolvedValue(undefined),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login', identities: [],
    getClientForAccount: () => client as never,
    getAllConnectedClients: () => new Map([['login', client]]) as never,
  });
  useSettingsStore.setState({
    enableUnifiedMailbox: false, interfaceLayout: 'default', mailLayout: 'split', disableThreading: true,
    singleKeyShortcuts: true, markAsReadDelay: -1, clearSearchOnFolderChange: false, proInterface: false,
  } as never);
  useUIStore.setState({ activeView: 'list', sidebarOpen: false });
  toggleStar = vi.fn().mockResolvedValue(true);
  deleteEmail = vi.fn().mockResolvedValue(true);
  useEmailStore.setState({
    emails: [message('m1', 30), message('m2', 20, false), message('m3', 10, false)],
    listRows: null, selectedEmail: null, selectedMailbox: 'inbox', mailboxes: folders,
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', selectedKeyword: null,
    selectedEmailKeys: new Set(),
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
    fetchEmailContent: vi.fn().mockResolvedValue(undefined),
    toggleStar,
    deleteEmail,
  } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ready = () => screen.findByText('message list', {}, { timeout: 5000 });
const open = async (id: string) => {
  const email = useEmailStore.getState().emails.find((e) => e.id === id)!;
  await act(async () => { await (seen.list!.onEmailSelect as (e: Email) => Promise<unknown>)(email); });
};
const press = async (key: string, init: Partial<KeyboardEventInit> = {}) =>
  act(async () => { fireEvent.keyDown(window, { key, ...init }); });
const openId = () => useEmailStore.getState().selectedEmail?.id ?? null;
const pane = () => useUIStore.getState().activeView;
const openThread = async (id = 'm1') => {
  const latestEmail = useEmailStore.getState().emails.find((e) => e.id === id)!;
  const thread = { threadId: latestEmail.threadId, threadKey: latestEmail.threadId, latestEmail, emails: [latestEmail] };
  client.getThreadEmails = vi.fn().mockResolvedValue([latestEmail]);
  await act(async () => { await (seen.list!.onOpenConversation as (row: typeof thread) => Promise<void>)(thread); });
  await screen.findByTestId('thread');
  return latestEmail;
};

describe('panes on a phone', () => {
  beforeEach(() => { device.current = { isMobile: true, isCompact: false }; });

  it('shows the reader for a picked message, and the list again on Back', async () => {
    render(<MailApp />);
    await ready();
    await open('m2');
    expect(openId()).toBe('m2');
    expect(pane()).toBe('viewer');
    act(() => { (seen.viewer!.onBack as () => void)(); });
    expect(openId()).toBeNull();
    expect(pane()).toBe('list');
  });

  it.each([
    ['a folder', 'stub folder'],
    ['a tag', 'stub tag'],
    ['an account folder', 'stub account folder'],
  ])('closes the drawer and shows the list after picking %s', async (_what, button) => {
    useUIStore.setState({ activeView: 'viewer', sidebarOpen: true });
    useEmailStore.setState({ selectedEmail: useEmailStore.getState().emails[0] } as never);
    render(<MailApp />);
    await ready();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: button })); });
    expect(useUIStore.getState().sidebarOpen).toBe(false);
    expect(pane()).toBe('list');
  });

  it('closes the message and shows the list on Escape', async () => {
    render(<MailApp />);
    await ready();
    await open('m1');
    expect(pane()).toBe('viewer');
    await press('Escape');
    expect(openId()).toBeNull();
    expect(pane()).toBe('list');
  });

  it('shows the newly opened single message after leaving a conversation with Escape, so Delete hits what is on screen', async () => {
    render(<MailApp />);
    await ready();
    await openThread('m1');
    await press('Escape');
    expect(pane()).toBe('list');

    await open('m2');
    expect(openId()).toBe('m2');
    expect(screen.queryByTestId('thread')).toBeNull();
    expect(await screen.findByTestId('reader')).toHaveTextContent('m2');

    await press('Delete');
    await waitFor(() => expect(deleteEmail).toHaveBeenCalledWith(client, 'm2', false, expect.any(String)));
  });

  it('clears the conversation when closing Reply with X on a phone, so Delete does not target a hidden or mismatched mail', async () => {
    render(<MailApp />);
    await ready();
    const m1 = await openThread('m1');
    await act(async () => { await (seen.conversation!.onReply as (e: Email) => Promise<void>)(m1); });
    await screen.findByTestId('composer');

    // Close the composer with X: returns to the list with nothing open behind it.
    act(() => { (seen.composer!.onClose as () => void)(); });
    expect(pane()).toBe('list');
    await press('Delete');
    expect(deleteEmail).not.toHaveBeenCalled();

    // Now open single message m2: reader must show m2 (not old conversation m1).
    await open('m2');
    expect(screen.queryByTestId('thread')).toBeNull();
    expect(await screen.findByTestId('reader')).toHaveTextContent('m2');
  });

  it('targets the open phone conversation when Delete is pressed on a hardware keyboard', async () => {
    render(<MailApp />);
    await ready();
    await openThread('m1');

    await press('Delete');
    await waitFor(() => expect(deleteEmail).toHaveBeenCalledWith(client, 'm1', false, expect.any(String)));
    expect(pane()).toBe('list');
    expect(screen.queryByTestId('thread')).toBeNull();
  });

  it('drops an in-flight conversation load when a single message is opened over it', async () => {
    let finishThread!: (emails: Email[]) => void;
    client.getThreadEmails = vi.fn().mockImplementation(() => new Promise<Email[]>((resolve) => { finishThread = resolve; }));
    render(<MailApp />);
    await ready();
    const m1 = useEmailStore.getState().emails[0];
    const thread = { threadId: m1.threadId, threadKey: m1.threadId, latestEmail: m1, emails: [m1] };
    act(() => { void (seen.list!.onOpenConversation as (row: typeof thread) => Promise<void>)(thread); });
    await screen.findByTestId('thread');

    await open('m2');
    await act(async () => { finishThread([m1]); });
    expect(screen.queryByTestId('thread')).toBeNull();
    expect(await screen.findByTestId('reader')).toHaveTextContent('m2');
  });

  it('targets the open single message on a phone instead of hidden ticked list rows when Delete is pressed', async () => {
    const prevBatchDelete = useEmailStore.getState().batchDelete;
    const batchDelete = vi.fn().mockResolvedValue(true);
    useEmailStore.setState({
      batchDelete,
      selectedEmailKeys: new Set(['m1', 'm3']),
    } as never);
    try {
      render(<MailApp />);
      await ready();
      await open('m2');
      expect(pane()).toBe('viewer');
      expect(await screen.findByTestId('reader')).toHaveTextContent('m2');

      await press('Delete');
      await waitFor(() => expect(deleteEmail).toHaveBeenCalledWith(client, 'm2', false, expect.any(String)));
      expect(batchDelete).not.toHaveBeenCalled();
    } finally {
      useEmailStore.setState({ batchDelete: prevBatchDelete } as never);
    }
  });
});

describe("the phone header's folder name", () => {
  it('names a folder the list no longer has in the language of the page', async () => {
    device.current = { isMobile: true, isCompact: false };
    useEmailStore.setState({ selectedMailbox: 'gone' } as never);
    render(<MailApp />);
    await ready();
    expect(screen.getByTestId('phone-title')).toHaveTextContent('sidebar.mailboxes.inbox');
  });

  it.each([
    ['a merged folder', { isUnifiedView: true, unifiedRole: 'sent', selectedMailbox: UNIFIED_MAILBOX_IDS.sent }, 'sidebar.unified_sent'],
    ['a view across accounts', { selectedMailbox: CROSS_VIEW_IDS.starred }, 'sidebar.unified_all_starred'],
  ])('names %s as the sidebar does', async (_name, state, title) => {
    device.current = { isMobile: true, isCompact: false };
    useEmailStore.setState(state as never);
    render(<MailApp />);
    await ready();
    expect(screen.getByTestId('phone-title')).toHaveTextContent(title);
  });

  // "All accounts" from the account menu lists the merged folders under
  // their plain names: so do the header and the heading.
  it.each([
    ['sent', 'sidebar.mailboxes.sent'],
    ['junk', 'sidebar.mailboxes.spam'],
  ] as const)('names the merged %s folder of All accounts as the sidebar does', async (role, title) => {
    device.current = { isMobile: true, isCompact: false };
    const accountsBefore = useAccountStore.getState().accounts;
    useAccountStore.setState({
      accounts: [{ id: 'a', isConnected: true }, { id: 'b', isConnected: true }],
    } as never);
    useSettingsStore.setState({ enableUnifiedMailbox: true, unifiedCrossAccount: true } as never);
    usePolicyStore.setState({ demoFeatureOverrides: { unifiedCrossAccountEnabled: true } } as never);
    useEmailStore.setState({ isUnifiedView: true, unifiedRole: role, selectedMailbox: UNIFIED_MAILBOX_IDS[role] } as never);
    try {
      render(<MailApp />);
      await ready();
      expect(screen.getByTestId('phone-title')).toHaveTextContent(title);
    } finally {
      useAccountStore.setState({ accounts: accountsBefore } as never);
      usePolicyStore.setState({ demoFeatureOverrides: {} } as never);
    }
  });
});

describe('a saved search', () => {
  it.each([
    ['a phone', true],
    ['a computer', false],
  ])('runs its query in the open folder on %s, and shows the list on a phone', async (_width, isMobile) => {
    device.current = { isMobile, isCompact: false };
    const searchEmails = vi.fn().mockResolvedValue(undefined);
    useEmailStore.setState({ searchEmails } as never);
    useUIStore.setState({ activeView: 'viewer', sidebarOpen: true });
    render(<MailApp />);
    await ready();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'stub saved search' })); });
    expect(useEmailStore.getState().searchQuery).toBe('invoice');
    expect(searchEmails).toHaveBeenCalledWith(client, 'invoice');
    expect(useUIStore.getState().sidebarOpen).toBe(!isMobile);
    expect(pane()).toBe(isMobile ? 'list' : 'viewer');
  });
});

describe.each([
  ['a compact desktop', true],
  ['a computer', false],
])('panes on %s', (_width, isCompact) => {
  beforeEach(() => { device.current = { isMobile: false, isCompact }; });

  it('leaves the pane and the drawer alone when a folder is picked', async () => {
    useUIStore.setState({ activeView: 'viewer', sidebarOpen: true });
    render(<MailApp />);
    await ready();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'stub folder' })); });
    expect(useEmailStore.getState().selectedMailbox).toBe('archive');
    expect(pane()).toBe('viewer');
    expect(useUIStore.getState().sidebarOpen).toBe(true);
  });

  it('opens a picked message without changing the pane', async () => {
    render(<MailApp />);
    await ready();
    await open('m2');
    expect(openId()).toBe('m2');
    expect(pane()).toBe('list');
  });
});

describe('narrowing to a phone', () => {
  it('keeps an open message on screen', async () => {
    useEmailStore.setState({ selectedEmail: { ...message('m1', 30), bodyValues: {} } } as never);
    const { rerender } = render(<MailApp />);
    await ready();
    device.current = { isMobile: true, isCompact: false };
    rerender(<MailApp />);
    await waitFor(() => expect(pane()).toBe('viewer'));
  });

  it('shows the list when nothing is open', async () => {
    useUIStore.setState({ activeView: 'viewer' });
    const { rerender } = render(<MailApp />);
    await ready();
    device.current = { isMobile: true, isCompact: false };
    rerender(<MailApp />);
    await waitFor(() => expect(pane()).toBe('list'));
  });
});

describe('next and previous', () => {
  it('j and k open the next and the previous message', async () => {
    render(<MailApp />);
    await ready();
    await open('m1');
    await press('j');
    expect(openId()).toBe('m2');
    await press('j');
    expect(openId()).toBe('m3');
    await press('j');
    expect(openId()).toBe('m3');
    await press('k');
    expect(openId()).toBe('m2');
  });

  it("the reader's Next and Previous open the neighbours, and are left out at the ends", async () => {
    render(<MailApp />);
    await ready();
    await open('m1');
    await screen.findByTestId('reader', {}, { timeout: 5000 });
    await waitFor(() => expect(seen.viewer?.onNavigateNext).toBeTypeOf('function'));
    expect(seen.viewer?.onNavigatePrev).toBeUndefined();
    await act(async () => { await (seen.viewer!.onNavigateNext as () => Promise<unknown>)(); });
    expect(openId()).toBe('m2');
    await waitFor(() => expect(seen.viewer?.onNavigatePrev).toBeTypeOf('function'));
    await act(async () => { await (seen.viewer!.onNavigatePrev as () => Promise<unknown>)(); });
    expect(openId()).toBe('m1');
    await open('m3');
    await waitFor(() => expect(seen.viewer?.onNavigateNext).toBeUndefined());
  });

  it("the reader's Next and Previous step by the list's rows, as j and k do (#1904)", async () => {
    // m1 and its older reply m0 are one conversation, drawn as m1's row.
    useSettingsStore.setState({ disableThreading: false } as never);
    const m0 = { ...message('m0', 25), threadId: 't-m1' } as Email;
    useEmailStore.setState({
      emails: [message('m1', 30), m0, message('m2', 20)],
      listRows: [{ key: 'm1', members: ['m1', 'm0'] }, { key: 'm2', members: ['m2'] }],
    } as never);
    render(<MailApp />);
    await ready();
    await open('m1');
    await screen.findByTestId('reader', {}, { timeout: 5000 });
    await waitFor(() => expect(seen.viewer?.onNavigateNext).toBeTypeOf('function'));
    await act(async () => { await (seen.viewer!.onNavigateNext as () => Promise<unknown>)(); });
    expect(openId()).toBe('m2');
    await waitFor(() => expect(seen.viewer?.onNavigateNext).toBeUndefined());
    await act(async () => { await (seen.viewer!.onNavigatePrev as () => Promise<unknown>)(); });
    expect(openId()).toBe('m1');
  });

  it("the reader's Next and Previous follow rows the list publishes after the message opened", async () => {
    // The list draws its rows after the page and publishes them then: a new
    // message, or a conversation unfolded with the reader open, changes the
    // rows without the page drawing again.
    useSettingsStore.setState({ disableThreading: false } as never);
    const m0 = { ...message('m0', 25), threadId: 't-m1' } as Email;
    useEmailStore.setState({ emails: [message('m1', 30), m0, message('m2', 20)], listRows: null } as never);
    render(<MailApp />);
    await ready();
    await open('m1');
    await screen.findByTestId('reader', {}, { timeout: 5000 });
    act(() => {
      useEmailStore.getState().setListRows([{ key: 'm1', members: ['m1', 'm0'] }, { key: 'm2', members: ['m2'] }], useEmailStore.getState().emails);
    });
    await waitFor(() => expect(seen.viewer?.onNavigateNext).toBeTypeOf('function'));
    await act(async () => { await (seen.viewer!.onNavigateNext as () => Promise<unknown>)(); });
    expect(openId()).toBe('m2');
    // At the end of the list, Next is left out again.
    await waitFor(() => expect(seen.viewer?.onNavigateNext).toBeUndefined());
    // m1's row folded away under a header: m2 has no row above it, and Previous goes too.
    act(() => {
      useEmailStore.getState().setListRows([{ key: 'm2', members: ['m2'] }], useEmailStore.getState().emails);
    });
    await waitFor(() => expect(seen.viewer?.onNavigatePrev).toBeUndefined());
  });

  it('n opens the next unread message, and says so when none is left', async () => {
    render(<MailApp />);
    await ready();
    await open('m1');
    await press('n');
    expect(openId()).toBe('m2');
    await open('m3');
    await press('n');
    expect(openId()).toBe('m3');
    expect(useToastStore.getState().toasts.map((t) => t.title)).toContain('shortcuts.navigation.no_more_unread');
  });
});

describe('single keys', () => {
  it.each([
    ['r', 'reply'],
    ['a', 'replyAll'],
    ['f', 'forward'],
    ['c', 'compose'],
  ])('%s opens the composer as %s', async (key, mode) => {
    render(<MailApp />);
    await ready();
    await open('m1');
    await press(key);
    await screen.findByTestId('composer', {}, { timeout: 5000 });
    expect(seen.composerMode).toBe(mode);
  });

  it('s stars the open message', async () => {
    render(<MailApp />);
    await ready();
    await open('m1');
    await press('s');
    await waitFor(() => expect(toggleStar).toHaveBeenCalledWith(client, 'm1', expect.any(String)));
  });

  it('Escape closes the open message on a computer and keeps the pane', async () => {
    render(<MailApp />);
    await ready();
    await open('m1');
    await press('Escape');
    expect(openId()).toBeNull();
    expect(pane()).toBe('list');
  });

  it('keys do nothing while the composer is open', async () => {
    render(<MailApp />);
    await ready();
    await open('m1');
    await press('c');
    await screen.findByTestId('composer', {}, { timeout: 5000 });
    await press('j');
    expect(openId()).toBe('m1');
  });
});

describe('keys with rows ticked and another message open', () => {
  /** What was asked of the store, and for which messages. */
  let asked: string[];
  const originals = useEmailStore.getState();
  beforeEach(() => {
    asked = [];
    seen.moving = null;
    client.supportsContacts = () => false;
    window.bulwarkDesktop = { version: 1, platform: 'win32', menu: { setState: () => {}, onCommand: () => () => {} } } as never;
    const single = (name: string) => vi.fn(async (_client: unknown, id: string) => { asked.push(`${name} ${id}`); return true; });
    const batch = (name: string) => vi.fn(async () => { asked.push(`${name} ${[...useEmailStore.getState().selectedEmailKeys].join()}`); return true; });
    useEmailStore.setState({
      deleteEmail: single('delete'), moveThreadToMailbox: single('archive'), markAsSpam: single('spam'), toggleStar: single('star'), markAsRead: single('read'),
      batchDelete: batch('delete'), batchArchive: batch('archive'), batchMarkAsSpam: batch('spam'), batchSetStarred: batch('star'), batchMarkAsRead: batch('read'),
    } as never);
  });
  afterEach(() => {
    resetDesktopCommands();
    window.bulwarkDesktop = undefined;
    act(() => useMoveDialogStore.setState({ request: null }));
    const { deleteEmail: d, moveThreadToMailbox, markAsSpam, toggleStar: star, markAsRead, batchDelete, batchArchive, batchMarkAsSpam, batchSetStarred, batchMarkAsRead } = originals;
    useEmailStore.setState({ deleteEmail: d, moveThreadToMailbox, markAsSpam, toggleStar: star, markAsRead, batchDelete, batchArchive, batchMarkAsSpam, batchSetStarred, batchMarkAsRead });
  });

  const layouts: Record<string, () => void> = {
    'the focused layout': () => useSettingsStore.setState({ mailLayout: 'focus' }),
    'the split layout with room for one pane': () => { device.splitFits = false; },
    'Mountain View': () => useSettingsStore.setState({ interfaceLayout: 'mountain-view' }),
    'a phone': () => { device.current = { isMobile: true, isCompact: false }; },
    'the split layout': () => {},
    'the layout with the pane below': () => useSettingsStore.setState({ mailLayout: 'horizontal' }),
    'the wide layout': () => useSettingsStore.setState({ mailLayout: 'wide' }),
  };
  const COVERED = ['the focused layout', 'the split layout with room for one pane', 'Mountain View', 'a phone'];
  const BESIDE = ['the split layout', 'the layout with the pane below'];
  const command = (id: string) => act(async () => { runDesktopCommand(id); });
  const ACTIONS: [name: string, run: () => Promise<unknown>][] = [
    ['delete', () => press('Delete')], ['archive', () => press('e')], ['spam', () => press('!')],
    ['star', () => command('message.star')], ['read', () => command('message.markRead')],
  ];
  const show = async (layout: string) => {
    layouts[layout]();
    render(<MailApp />);
    await ready();
    act(() => useEmailStore.setState({ selectedEmailKeys: new Set(['m1', 'm3']) }));
    await open('m2');
  };
  const cases = (names: string[]) => names.flatMap((layout) => ACTIONS.map(([action, run]) => [action, layout, run] as const));

  it.each(cases(COVERED))('%s goes to the open message in its place: %s', async (action, layout, run) => {
    await show(layout);
    await run();
    await waitFor(() => expect(asked).toEqual([`${action} m2`]));
    expect([...useEmailStore.getState().selectedEmailKeys]).toEqual(['m1', 'm3']);
  });

  it.each(cases(BESIDE))('%s goes to the ticked rows beside it: %s', async (action, layout, run) => {
    await show(layout);
    await run();
    await waitFor(() => expect(asked).toEqual([`${action} m1,m3`]));
  });

  it.each([...COVERED.map((layout) => [layout, ['m2']] as const), ...BESIDE.map((layout) => [layout, ['m1', 'm3']] as const)])('Move to… takes the messages on screen: %s', async (layout, ids) => {
    await show(layout);
    await command('message.move');
    await waitFor(() => expect(seen.moving ?? useMoveDialogStore.getState().request?.emails.map((e) => e.id)).toEqual(ids));
  });

  it.each(COVERED.flatMap((layout) => [[layout, 'Back'], [layout, 'Escape']]))('the ticked rows count again in the list: %s, %s', async (layout, way) => {
    await show(layout);
    await screen.findByTestId('reader');
    if (way === 'Back') await act(async () => { (seen.viewer!.onBack as () => void)(); });
    else await press('Escape');
    expect(openId()).toBeNull();
    await press('Delete');
    await waitFor(() => expect(asked).toEqual(['delete m1,m3']));
  });

  it('Delete in full screen goes to the open message, with a row of its conversation ticked behind it', async () => {
    const answer = { ...message('m4', 5), threadId: 't-m2' };
    useSettingsStore.setState({ disableThreading: false });
    useEmailStore.setState({ emails: [...useEmailStore.getState().emails, answer] });
    render(<MailApp />);
    await ready();
    act(() => useEmailStore.setState({ selectedEmailKeys: new Set(['m4']), listRows: [{ key: 'm2', members: ['m2', 'm4'] }] as never }));
    await open('m2');
    await act(async () => { (seen.viewer!.onToggleFullscreen as () => void)(); });
    await press('Delete');
    await waitFor(() => expect(asked).toEqual(['delete m2']));
  });

  describe.each(['the split layout', 'the layout with the pane below', 'the wide layout'])('rows ticked with Shift+J in full screen: %s', (layout) => {
    const fullScreen = () => act(async () => { (seen.viewer!.onToggleFullscreen as () => void)(); });
    const readerPane = () => screen.getByTestId('reader').closest('[data-pane="reader"]')!;
    beforeEach(async () => {
      layouts[layout]();
      useEmailStore.setState({ lastSelectedEmailKey: null, selectionFocus: null });
      render(<MailApp />);
      await ready();
      await open('m2');
      await fullScreen();
      await press('J', { shiftKey: true });
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual(['m2', 'm3']);
    });

    it('leave the message on screen, and Delete goes to it', async () => {
      expect(screen.getByTestId('reader')).toHaveTextContent('m2');
      expect(readerPane()).not.toHaveClass('desk:hidden');
      await press('Delete');
      await waitFor(() => expect(asked).toEqual(['delete m2']));
    });

    it('count again out of full screen, and take the reader', async () => {
      await fullScreen();
      expect(seen.viewer!.isFullscreen).toBe(false);
      expect(seen.viewer!.email).toBeNull();
      await press('Delete');
      await waitFor(() => expect(asked).toEqual(['delete m2,m3']));
    });
  });

  it.each(['Back', 'Escape'])('Delete leaves the ticked rows alone behind a message that did not open, until %s', async (way) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    client.getEmail = vi.fn().mockRejectedValue(new Error('No answer'));
    await show('the focused layout');
    const notice = () => seen.viewer!.emptyPaneContent as React.ReactElement<{ onBack: () => void }>;
    await waitFor(() => expect(notice()?.type).toBe(ReaderOpenFailure));
    expect(seen.viewer!.email).toBeNull();
    await press('Delete');
    // Back in the list the same key takes them: once, so the first press did not.
    if (way === 'Back') await act(async () => { notice().props.onBack(); });
    else await press('Escape');
    await press('Delete');
    await waitFor(() => expect(asked).toEqual(['delete m1,m3']));
  });

  it('follows the window when it gets too narrow for both panes', async () => {
    layouts['the split layout']();
    const page = render(<MailApp />);
    await ready();
    act(() => useEmailStore.setState({ selectedEmailKeys: new Set(['m1', 'm3']) }));
    await open('m2');
    device.splitFits = false;
    page.rerender(<MailApp onFolderShown={() => {}} />);
    await press('Delete');
    await waitFor(() => expect(asked).toEqual(['delete m2']));
  });
});
