import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClientDouble, type ClientDouble } from '@/lib/__tests__/helpers/client-double';
import { openMailLink, resetMailLinks } from '@/lib/desktop/mail-links';
import { useRegisteredCommandGroups } from '@/lib/command-registry';
import { DEFAULT_MAILBOX_RIGHTS, UNIFIED_MAILBOX_IDS, type Email, type Mailbox } from '@/lib/jmap/types';
import { DEFAULT_SEARCH_FILTERS, type SavedSearch } from '@/lib/jmap/search-utils';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { useUIStore } from '@/stores/ui-store';
import { EmbeddedContext } from '@/hooks/use-is-embedded';
import { bumpStoreEpoch } from '@/lib/store-epoch';
import type { ComposerCloseOptions, ComposerRequestClose } from '@/components/email/email-composer';

type ComposerProps = {
  onClose: () => void;
  requestCloseRef?: { current: ComposerRequestClose | null };
};

const composerClose = vi.hoisted(() => ({
  request: vi.fn<ComposerRequestClose>(),
  offered: false,
  onClose: undefined as undefined | (() => void),
}));
const sidebarProps = vi.hoisted(() => ({ current: null as Record<string, unknown> | null }));
const commandGroups = vi.hoisted(() => ({ current: [] as ReturnType<typeof useRegisteredCommandGroups> }));

vi.mock('next/dynamic', async () => (await import('./helpers/mail-app-mocks')).lazyDynamic());
vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/layout/sidebar', () => ({
  Sidebar: (props: Record<string, unknown>) => {
    sidebarProps.current = props;
    return (
      <div>
        <button onClick={() => (props.onMailboxSelect as (id: string) => void)('inbox')}>stub inbox</button>
        <button onClick={() => (props.onMailboxSelect as (id: string) => void)('sent')}>stub sent</button>
        <button onClick={() => (props.onMailboxSelect as (id: string) => void)('archive')}>stub archive</button>
        <button onClick={() => (props.onCompose as () => void)?.()}>stub compose</button>
      </div>
    );
  },
}));
vi.mock('@/components/email/email-composer', () => ({
  EmailComposer: function Composer({ onClose, requestCloseRef }: ComposerProps) {
    composerClose.onClose = onClose;
    React.useEffect(() => {
      if (!requestCloseRef) return;
      requestCloseRef.current = composerClose.request;
      composerClose.offered = true;
      return () => { requestCloseRef.current = null; };
    }, [requestCloseRef]);
    return <div data-testid="stub-composer">stub composer</div>;
  },
}));
vi.mock('@/components/search/mv-search-form', () => ({ MvSearchForm: () => null }));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ email, onReply, onBack, mvInlineComposer }: { email?: { id: string } | null; onReply: () => void; onBack?: () => void; mvInlineComposer?: React.ReactNode }) => (
    <div data-testid="viewer" data-email={email?.id ?? 'none'}>
      {email ? `reading ${email.id}` : 'welcome'}
      <button onClick={() => onReply()}>stub reply</button>
      <button onClick={() => onBack?.()}>stub back</button>
      {mvInlineComposer && <div data-testid="mv-inline-slot">{mvInlineComposer}</div>}
    </div>
  ),
}));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/layout/mobile-header', () => ({ MobileHeader: () => null }));
vi.mock('@/components/layout/mv-side-panel', () => ({ MvSidePanel: () => null }));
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
vi.mock('@/hooks/use-media-query', async () => (await import('./helpers/mail-app-mocks')).desktopScreen());
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));
vi.mock('@/components/email/email-list', () => ({
  EmailList: (props: Record<string, unknown>) => {
    const emails = (props.emails as Email[]) ?? [];
    return (
      <div>
        message list
        {emails.map((e) => (
          <button key={e.id} onClick={() => (props.onEmailSelect as (em: Email) => void)?.(e)}>
            open {e.id}
          </button>
        ))}
      </div>
    );
  },
}));
vi.mock('@/components/email/mail-list-menus', () => ({
  MailFolderMenu: ({ onEmptyFolder }: { onEmptyFolder?: () => void }) => (
    <button onClick={() => onEmptyFolder?.()}>list header empty</button>
  ),
  MailFolderMenuItems: () => null,
  MailListMenuEntries: () => null,
  MailGroupByDateItem: () => null,
}));
vi.mock('@/i18n/catalog-ready', () => ({ isFullCatalogReady: () => true, waitForFullCatalog: async () => {} }));

const { MailApp } = await import('../mail-app');

function CommandProbe() {
  commandGroups.current = useRegisteredCommandGroups();
  return null;
}

const box = (id: string, name: string, role?: string, extra: Partial<Mailbox> = {}): Mailbox => ({
  id, name, role: role as Mailbox['role'], sortOrder: 0, totalEmails: 1, unreadEmails: 0,
  totalThreads: 1, unreadThreads: 0, myRights: DEFAULT_MAILBOX_RIGHTS, isSubscribed: true, ...extra,
});
const foldersA = [box('inbox', 'Inbox', 'inbox'), box('sent', 'Sent', 'sent'), box('archive', 'Archive', 'archive'), box('trash', 'Trash', 'trash'), box('work', 'Work')];
const foldersB = [box('inbox', 'Inbox', 'inbox'), box('inbox-b', 'Inbox', 'inbox'), box('sent-b', 'Sent', 'sent'), box('team:inbox', 'Team', 'inbox', { isShared: true, accountId: 'team', originalId: 'inbox' })];
const msg = (id: string, mailboxId = 'inbox'): Email => ({
  id, threadId: `t-${id}`, mailboxIds: { [mailboxId]: true }, keywords: { $seen: true },
  from: [{ name: 'Ann', email: 'ann@example.org' }], to: [{ email: 'a@example.org' }],
  subject: id, preview: 'Hi', receivedAt: '2026-11-01T10:00:00Z',
  size: 10, hasAttachment: false, textBody: [], htmlBody: [], bodyValues: { '1': { value: 'hello' } },
}) as Email;

let clientA: ClientDouble;
let clientB: ClientDouble;
let fetchEmails: ReturnType<typeof vi.fn>;
let searchEmails: ReturnType<typeof vi.fn>;
let switchAccount: ReturnType<typeof vi.fn>;
let markMailboxAsReadA: ReturnType<typeof vi.fn>;
let markMailboxAsReadB: ReturnType<typeof vi.fn>;
let markAllAsReadA: ReturnType<typeof vi.fn>;
let markAllAsReadB: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  resetMailLinks();
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  useUIStore.setState({ activeView: 'list', sidebarOpen: false, sidebarCollapsed: false });
  sidebarProps.current = null;
  commandGroups.current = [];
  composerClose.offered = false;
  composerClose.onClose = undefined;
  composerClose.request = vi.fn((afterClose?: () => void) => {
    composerClose.onClose?.();
    afterClose?.();
  });

  markMailboxAsReadA = vi.fn().mockResolvedValue(1);
  markMailboxAsReadB = vi.fn().mockResolvedValue(1);
  markAllAsReadA = vi.fn().mockResolvedValue(2);
  markAllAsReadB = vi.fn().mockResolvedValue(2);
  clientA = makeClientDouble({
    getAccountId: () => 'acc-a', getUsername: () => 'a@example.org', getMailboxes: async () => foldersA,
    getEmail: async (id: string) => msg(id),
    markMailboxAsRead: markMailboxAsReadA, markAllAsRead: markAllAsReadA,
    updateMailbox: vi.fn().mockResolvedValue(undefined),
  });
  clientB = makeClientDouble({
    getAccountId: () => 'acc-b', getUsername: () => 'b@example.org', getMailboxes: async () => foldersB,
    getEmail: async (id: string) => msg(id),
    markMailboxAsRead: markMailboxAsReadB, markAllAsRead: markAllAsReadB,
  });
  switchAccount = vi.fn(async (loginId: string) => {
    const nextClient = loginId === 'login-b' ? clientB : clientA;
    useAuthStore.setState({ activeAccountId: loginId, client: nextClient as never });
    useEmailStore.setState({ mailboxes: loginId === 'login-b' ? foldersB : foldersA });
  });
  useAccountStore.setState({
    accounts: [
      { id: 'login-a', email: 'a@example.org', isConnected: true, cookieSlot: 0 } as never,
      { id: 'login-b', email: 'b@example.org', isConnected: true, cookieSlot: 1 } as never,
    ],
  });
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: clientA as never, activeAccountId: 'login-a', identities: [],
    switchAccount: switchAccount as never,
    getClientForAccount: ((id: string) => (id === 'login-b' ? clientB : id === 'login-a' ? clientA : undefined)) as never,
    getAllConnectedClients: (() => new Map([['login-a', clientA], ['login-b', clientB]])) as never,
  });
  useSettingsStore.setState({
    enableUnifiedMailbox: true, unifiedCrossAccount: true, interfaceLayout: 'default', mailLayout: 'split',
    replyUnderMessage: true, simpleMode: false, composeFullArea: false, listHeader: true, clearSearchOnFolderChange: true,
  } as never);
  fetchEmails = vi.fn().mockResolvedValue(undefined);
  searchEmails = vi.fn().mockResolvedValue(undefined);
  useEmailStore.setState({
    ...useEmailStore.getInitialState(),
    emails: [msg('m1'), msg('m2')], selectedEmail: msg('m1'), selectedMailbox: 'inbox', selectedKeyword: null,
    mailboxes: foldersA, viewingAccountId: null, accountMailboxes: { 'login-b': foldersB },
    isUnifiedView: false, unifiedRole: null, isScheduledView: false,
    searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails, searchEmails,
    fetchAccountMailboxes: vi.fn().mockResolvedValue(undefined),
    emptyMailbox: vi.fn(async () => {
      useEmailStore.setState({ emails: [], selectedEmail: null });
      return true;
    }),
    advancedSearch: vi.fn().mockResolvedValue(undefined),
    fetchUnifiedEmails: vi.fn().mockResolvedValue(undefined),
    refreshUnifiedCounts: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
  } as never, true);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useToastStore.getState().clearToasts();
});

const listPane = () => screen.getByText('message list').closest('section')!;
const composer = () => screen.queryByTestId('stub-composer');

async function openReply() {
  fireEvent.click(await screen.findByText('stub reply'));
  await waitFor(() => expect(composer()).not.toBeNull());
  await waitFor(() => expect(composerClose.offered).toBe(true));
}

async function openCompose() {
  fireEvent.click(await screen.findByText('stub compose'));
  await waitFor(() => expect(composer()).not.toBeNull());
  await waitFor(() => expect(composerClose.offered).toBe(true));
}

describe('leaving a folder closes non-floating composers', () => {
  it('closes a docked reply in Split when clicking the open folder, leaving no orphaned ReplyDock', async () => {
    render(<MailApp />);
    await openReply();
    expect(document.querySelector('[data-reply-dock]')).not.toBeNull();

    fireEvent.click(screen.getByText('stub inbox'));

    await waitFor(() => expect(composerClose.request).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(composer()).toBeNull());
    expect(document.querySelector('[data-reply-dock]')).toBeNull();
    expect(useEmailStore.getState().selectedEmail).toBeNull();
  });

  it.each([
    ['Focused list', { mailLayout: 'focus', simpleMode: false }],
    ['simple mode', { mailLayout: 'split', simpleMode: true }],
  ])('closes the composer in %s and uncovers the list when clicking the open folder', async (_name, layout) => {
    useSettingsStore.setState(layout as never);
    render(<MailApp />);
    await openReply();
    expect(listPane()).toHaveAttribute('inert');

    fireEvent.click(screen.getByText('stub inbox'));

    await waitFor(() => expect(composerClose.request).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(composer()).toBeNull());
    expect(listPane()).not.toHaveAttribute('inert');
    expect(listPane().className).not.toContain('desk:invisible');
  });

  it('closes a full-area composer in Split when clicking another folder', async () => {
    useSettingsStore.setState({ mailLayout: 'split', composeFullArea: true } as never);
    useEmailStore.setState({ selectedEmail: null });
    render(<MailApp />);
    await openCompose();
    expect(listPane()).toHaveAttribute('inert');

    fireEvent.click(screen.getByText('stub sent'));

    await waitFor(() => expect(composerClose.request).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(composer()).toBeNull());
    expect(listPane()).not.toHaveAttribute('inert');
    expect(useEmailStore.getState().selectedMailbox).toBe('sent');
  });

  it('stays in the current folder with the composer open when saving fails, and navigates once closed', async () => {
    let finishClose: () => void = () => {};
    composerClose.request.mockImplementationOnce((afterClose?: () => void) => {
      finishClose = () => { composerClose.onClose?.(); afterClose?.(); };
    });
    render(<MailApp />);
    await openReply();
    fetchEmails.mockClear();

    fireEvent.click(screen.getByText('stub sent'));

    expect(composerClose.request).toHaveBeenCalledTimes(1);
    expect(useEmailStore.getState().selectedMailbox).toBe('inbox');
    expect(useEmailStore.getState().selectedEmail?.id).toBe('m1');
    expect(composer()).not.toBeNull();
    expect(fetchEmails).not.toHaveBeenCalled();

    act(() => finishClose());
    await waitFor(() => expect(useEmailStore.getState().selectedMailbox).toBe('sent'));
    expect(composer()).toBeNull();
  });

  it('closes the composer for another account folder, shared mailbox of another login, unified folder, tag, saved search, command palette and deep link', async () => {
    render(<><MailApp /><CommandProbe /></>);

    // Unified folder
    await openReply();
    await act(async () => { await (sidebarProps.current!.onMailboxSelect as (id: string) => Promise<void>)(UNIFIED_MAILBOX_IDS.inbox); });
    expect(composerClose.request).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(composer()).toBeNull());
    expect(useEmailStore.getState().selectedMailbox).toBe(UNIFIED_MAILBOX_IDS.inbox);

    // Another account's folder (closes composer BEFORE viewingAccountId switches)
    useEmailStore.setState({ selectedMailbox: 'inbox', selectedEmail: msg('m1'), viewingAccountId: null, isUnifiedView: false });
    await openReply();
    let viewingAtClose: string | null | undefined;
    composerClose.request.mockImplementationOnce((afterClose?: () => void) => {
      viewingAtClose = useEmailStore.getState().viewingAccountId;
      composerClose.onClose?.();
      afterClose?.();
    });
    await act(async () => { await (sidebarProps.current!.onAccountMailboxSelect as (a: string | null, m: string) => Promise<void>)('login-b', 'inbox-b'); });
    expect(viewingAtClose).toBeNull();
    expect(useEmailStore.getState().viewingAccountId).toBe('login-b');
    expect(useEmailStore.getState().selectedMailbox).toBe('inbox-b');
    expect(composer()).toBeNull();

    // Shared mailbox under another login: closes composer BEFORE switchAccount runs
    useEmailStore.setState({ selectedMailbox: 'inbox', selectedEmail: msg('m1'), viewingAccountId: null });
    await openReply();
    let activeAtClose: string | null | undefined;
    composerClose.request.mockImplementationOnce((afterClose?: () => void) => {
      activeAtClose = useAuthStore.getState().activeAccountId;
      expect(switchAccount).not.toHaveBeenCalled();
      composerClose.onClose?.();
      afterClose?.();
    });
    await act(async () => { await (sidebarProps.current!.onLoginSharedMailboxSelect as (l: string, m: string) => Promise<void>)('login-b', 'team:inbox'); });
    expect(activeAtClose).toBe('login-a');
    expect(switchAccount).toHaveBeenCalledWith('login-b');
    expect(useEmailStore.getState().selectedMailbox).toBe('team:inbox');

    // Back to login-a for tag, saved search, palette, deep link
    act(() => {
      useAuthStore.setState({ activeAccountId: 'login-a', client: clientA as never });
      useEmailStore.setState({ mailboxes: foldersA, selectedMailbox: 'inbox', viewingAccountId: null, selectedEmail: msg('m1') });
    });

    // Tag
    await openReply();
    await act(async () => { await (sidebarProps.current!.onTagSelect as (k: string | null) => Promise<void>)('urgent'); });
    expect(composer()).toBeNull();
    expect(useEmailStore.getState().selectedKeyword).toBe('urgent');

    // Saved search
    useEmailStore.setState({ selectedKeyword: null, selectedEmail: msg('m1') });
    await openReply();
    const saved: SavedSearch = { id: 's1', name: 'Invoices', query: 'invoice', mailboxId: '', filters: { ...DEFAULT_SEARCH_FILTERS } };
    await act(async () => { await (sidebarProps.current!.onOpenSavedSearch as (s: SavedSearch) => Promise<void>)(saved); });
    expect(composer()).toBeNull();
    expect(searchEmails).toHaveBeenCalledWith(clientA, 'invoice');

    // Command palette "go-archive"
    useEmailStore.setState({ searchQuery: '', selectedEmail: msg('m1') });
    await openReply();
    const goArchive = commandGroups.current.flatMap((g) => g.commands).find((c) => c.id === 'go-archive');
    expect(goArchive).toBeDefined();
    act(() => { goArchive!.run(); });
    await waitFor(() => expect(useEmailStore.getState().selectedMailbox).toBe('archive'));
    expect(composer()).toBeNull();

    // Live folder deep link
    useEmailStore.setState({ selectedMailbox: 'inbox', selectedEmail: msg('m1') });
    await openReply();
    await act(async () => { openMailLink({ kind: 'folder', ref: 'sent' }, undefined, () => {}); });
    await waitFor(() => expect(useEmailStore.getState().selectedMailbox).toBe('sent'));
    expect(composer()).toBeNull();

    // Folder action "Empty Trash" from the sidebar opens Trash after closing the composer
    useEmailStore.setState({ selectedMailbox: 'inbox', selectedEmail: msg('m1') });
    await openReply();
    act(() => { void (sidebarProps.current!.onEmptyFolder as (id: string) => Promise<void>)('trash'); });
    await waitFor(() => expect(useEmailStore.getState().selectedMailbox).toBe('trash'));
    expect(composer()).toBeNull();
  });

  it('does not switch accounts when saving fails before opening a shared mailbox of another login', async () => {
    composerClose.request.mockImplementationOnce(() => {});
    render(<MailApp />);
    await openReply();

    await act(async () => {
      void (sidebarProps.current!.onLoginSharedMailboxSelect as (l: string, m: string) => Promise<void>)('login-b', 'team:inbox');
    });

    expect(composerClose.request).toHaveBeenCalledTimes(1);
    expect(switchAccount).not.toHaveBeenCalled();
    expect(useAuthStore.getState().activeAccountId).toBe('login-a');
    expect(useEmailStore.getState().selectedMailbox).toBe('inbox');
    expect(composer()).not.toBeNull();
  });

  it('keeps Mountain View floating window open and moves an inline reply into the floating window on folder click', async () => {
    useSettingsStore.setState({ interfaceLayout: 'mountain-view', mailLayout: 'focus' } as never);
    render(<MailApp />);

    // Floating compose window stays open
    await openCompose();
    fireEvent.click(screen.getByText('stub sent'));
    await waitFor(() => expect(useEmailStore.getState().selectedMailbox).toBe('sent'));
    expect(composerClose.request).not.toHaveBeenCalled();
    expect(composer()).not.toBeNull();

    // Close and test inline reply -> moves into floating window
    act(() => composerClose.onClose?.());
    await waitFor(() => expect(composer()).toBeNull());
    useEmailStore.setState({ selectedMailbox: 'inbox', selectedEmail: msg('m1') });
    await openReply();
    expect(screen.getByTestId('mv-inline-slot')).toContainElement(composer());

    fireEvent.click(screen.getByText('stub sent'));
    await waitFor(() => expect(useEmailStore.getState().selectedMailbox).toBe('sent'));
    expect(composerClose.request).not.toHaveBeenCalled();
    expect(composer()).not.toBeNull();
    expect(screen.queryByTestId('mv-inline-slot')).toBeNull();
  });

  it('closes a docked reply in Pro when opening a folder through folder actions', async () => {
    render(
      <EmbeddedContext.Provider value>
        <MailApp />
      </EmbeddedContext.Provider>,
    );
    await openReply();
    expect(document.querySelector('[data-reply-dock]')).not.toBeNull();

    await act(async () => {
      await (sidebarProps.current!.onAccountMailboxSelect as (a: string | null, m: string) => Promise<void>)('login-b', 'inbox-b');
    });

    await waitFor(() => expect(composer()).toBeNull());
    expect(document.querySelector('[data-reply-dock]')).toBeNull();
    expect(useEmailStore.getState().viewingAccountId).toBe('login-b');
  });

  it('marks the active login folder read from the sidebar without closing the composer or touching the viewed login', async () => {
    useEmailStore.setState({ viewingAccountId: 'login-b', selectedMailbox: 'inbox', selectedEmail: msg('m1') });
    render(<EmbeddedContext.Provider value><MailApp /></EmbeddedContext.Provider>);
    await openReply();

    await act(async () => {
      await (sidebarProps.current!.onMarkFolderRead as (id: string) => Promise<void>)('inbox');
    });

    expect(markMailboxAsReadA).toHaveBeenCalledWith('inbox', undefined);
    expect(markMailboxAsReadB).not.toHaveBeenCalled();
    expect(useEmailStore.getState().viewingAccountId).toBe('login-b');
    expect(composer()).not.toBeNull();
    expect(composerClose.request).not.toHaveBeenCalled();
  });

  it('honors the last click during a slow save across folders, messages, Back and duplicate clicks', async () => {
    // Mirrors useComposerClose: single in-flight save, replacing pending follow-up on each request.
    let saving = false;
    let saveCount = 0;
    let pending: { afterClose?: () => void; onAbort?: ComposerCloseOptions['onAbort'] } | null = null;
    const finishSave = () => {
      saving = false;
      const done = pending;
      pending = null;
      composerClose.onClose?.();
      done?.afterClose?.();
    };
    composerClose.request.mockImplementation((afterClose, opts) => {
      if (pending) pending.onAbort?.('overtaken');
      pending = { afterClose, onAbort: opts?.onAbort };
      if (saving) return;
      saving = true;
      saveCount += 1;
    });

    render(<MailApp />);

    // Folder A then Folder B -> lands in Archive with 1 save
    await openReply();
    fireEvent.click(screen.getByText('stub sent'));
    fireEvent.click(screen.getByText('stub archive'));
    await act(async () => { finishSave(); });
    await waitFor(() => expect(useEmailStore.getState().selectedMailbox).toBe('archive'));
    expect(saveCount).toBe(1);

    // Folder A then Message M2 -> M2 does not open early and stays open once saved
    act(() => useEmailStore.setState({ selectedMailbox: 'inbox', selectedEmail: msg('m1') }));
    await openReply();
    fireEvent.click(screen.getByText('stub sent'));
    fireEvent.click(screen.getByText('open m2'));
    expect(useEmailStore.getState().selectedEmail?.id).toBe('m1');
    await act(async () => { finishSave(); });
    await waitFor(() => expect(useEmailStore.getState().selectedEmail?.id).toBe('m2'));
    expect(useEmailStore.getState().selectedMailbox).toBe('inbox');

    // Message M2 then Folder Sent -> lands in Sent
    act(() => useEmailStore.setState({ selectedMailbox: 'inbox', selectedEmail: msg('m1') }));
    await openReply();
    fireEvent.click(screen.getByText('open m2'));
    fireEvent.click(screen.getByText('stub sent'));
    await act(async () => { finishSave(); });
    await waitFor(() => expect(useEmailStore.getState().selectedMailbox).toBe('sent'));

    // Folder Sent then Back in Focused list -> returns to Inbox list
    act(() => {
      useSettingsStore.setState({ mailLayout: 'focus' } as never);
      useEmailStore.setState({ selectedMailbox: 'inbox', selectedEmail: msg('m1') });
    });
    await openReply();
    fireEvent.click(screen.getByText('stub sent'));
    fireEvent.click(screen.getByText('stub back'));
    await act(async () => { finishSave(); });
    await waitFor(() => expect(composer()).toBeNull());
    expect(useEmailStore.getState().selectedMailbox).toBe('inbox');

    // Same folder clicked twice -> fetchEmails runs once
    act(() => {
      useSettingsStore.setState({ mailLayout: 'split' } as never);
      useEmailStore.setState({ selectedMailbox: 'inbox', selectedEmail: msg('m1') });
    });
    await openReply();
    fetchEmails.mockClear();
    fireEvent.click(screen.getByText('stub sent'));
    fireEvent.click(screen.getByText('stub sent'));
    await act(async () => { finishSave(); });
    await waitFor(() => expect(useEmailStore.getState().selectedMailbox).toBe('sent'));
    expect(fetchEmails).toHaveBeenCalledTimes(1);
  });

  it('drops stale folder and saved-search switches after a login change and reads live search state on folder change', async () => {
    let finishSave!: () => void;
    composerClose.request.mockImplementation((afterClose) => {
      finishSave = () => { composerClose.onClose?.(); afterClose?.(); };
    });
    render(<MailApp />);

    // Live searchQuery set during slow save is cleared when clearSearchOnFolderChange is on
    await openReply();
    fetchEmails.mockClear();
    searchEmails.mockClear();
    fireEvent.click(screen.getByText('stub sent'));
    act(() => useEmailStore.setState({ searchQuery: 'invoice' }));
    await act(async () => { finishSave(); });
    await waitFor(() => expect(useEmailStore.getState().selectedMailbox).toBe('sent'));
    expect(useEmailStore.getState().searchQuery).toBe('');
    expect(fetchEmails).toHaveBeenCalledWith(clientA, 'sent');
    expect(searchEmails).not.toHaveBeenCalled();

    // Login switches during slow save -> stale openFolder does not select login-a's folder in login-b
    act(() => useEmailStore.setState({ selectedMailbox: 'inbox', selectedEmail: msg('m1') }));
    await openReply();
    fireEvent.click(screen.getByText('stub sent'));
    await act(async () => {
      bumpStoreEpoch();
      useAuthStore.setState({ activeAccountId: 'login-b', client: clientB as never });
      useEmailStore.setState({ mailboxes: foldersB, selectedMailbox: 'inbox' });
    });
    await act(async () => { finishSave(); });
    expect(useEmailStore.getState().selectedMailbox).toBe('inbox');

    // Login switches during slow save -> stale openSavedSearch bails
    act(() => {
      bumpStoreEpoch();
      useAuthStore.setState({ activeAccountId: 'login-a', client: clientA as never });
      useEmailStore.setState({ mailboxes: foldersA, selectedMailbox: 'inbox', selectedEmail: msg('m1') });
    });
    await openReply();
    searchEmails.mockClear();
    const saved: SavedSearch = { id: 's1', name: 'Invoices', query: 'invoice', mailboxId: '', filters: { ...DEFAULT_SEARCH_FILTERS } };
    act(() => { void (sidebarProps.current!.onOpenSavedSearch as (s: SavedSearch) => Promise<void>)(saved); });
    await act(async () => {
      bumpStoreEpoch();
      useAuthStore.setState({ activeAccountId: 'login-b', client: clientB as never });
      useEmailStore.setState({ mailboxes: foldersB, selectedMailbox: 'inbox' });
    });
    await act(async () => { finishSave(); });
    expect(searchEmails).not.toHaveBeenCalled();
  });

  it('reports a dead deep link without closing an open composer', async () => {
    render(<MailApp />);
    await openReply();

    await act(async () => {
      openMailLink({ kind: 'folder', ref: 'junk' }, undefined, () => {});
    });

    expect(composerClose.request).not.toHaveBeenCalled();
    expect(composer()).not.toBeNull();
    expect(useEmailStore.getState().selectedMailbox).toBe('inbox');
    expect(useToastStore.getState().toasts.some((t) => t.type === 'error')).toBe(true);
  });

  it('closes the composer when emptying from the list header or deleting the open custom folder', async () => {
    // List header Empty Trash
    useEmailStore.setState({ selectedMailbox: 'trash', emails: [msg('m1', 'trash')], selectedEmail: msg('m1', 'trash') });
    render(<MailApp />);
    await openReply();
    expect(document.querySelector('[data-reply-dock]')).not.toBeNull();

    fireEvent.click(screen.getAllByText('list header empty')[0]);
    const emptyBtn = await screen.findByRole('button', { name: /empty_folder_delete/i });
    await act(async () => { fireEvent.click(emptyBtn); });
    await waitFor(() => expect(composer()).toBeNull());
    expect(document.querySelector('[data-reply-dock]')).toBeNull();

    // Deleting the open custom folder closes the composer after confirmation
    act(() => {
      useSettingsStore.setState({ mailLayout: 'focus' } as never);
      useEmailStore.setState({ selectedMailbox: 'work', emails: [msg('m1', 'work')], selectedEmail: msg('m1', 'work') });
    });
    await openReply();

    let delDone!: Promise<void>;
    act(() => {
      delDone = (sidebarProps.current!.onDeleteFolder as (id: string) => Promise<void>)('work');
    });
    const confirmDel = await screen.findByRole('button', { name: /empty_folder_move/i });
    await act(async () => {
      fireEvent.click(confirmDel);
      await delDone;
    });
    await waitFor(() => expect(composer()).toBeNull());
    expect(useEmailStore.getState().selectedMailbox).toBe('inbox');
    expect(listPane()).not.toHaveAttribute('inert');
  });
});
