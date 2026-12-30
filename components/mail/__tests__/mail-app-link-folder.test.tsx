import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClientDouble, type ClientDouble } from '@/lib/__tests__/helpers/client-double';
import { clearAllStores } from '@/lib/account-state-manager';
import { openMailLink, resetMailLinks } from '@/lib/desktop/mail-links';
import { parseMailPath, type MailDeepLink } from '@/lib/deep-links';
import { EmbeddedContext } from '@/hooks/use-is-embedded';
import { useSourceRequestStore } from '@/hooks/use-message-file-actions';
import { openHit } from '@/lib/global-search/open-hit';
import { forgetEmailPrefetches } from '@/lib/email-prefetch';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import { actionKeyFor, mailOrigin, markOrigin } from '@/lib/mail-origin';
import { UNIFIED_MAILBOX_IDS, type Email, type Mailbox } from '@/lib/jmap/types';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { withoutGoneFolder } from '@/stores/email/list-requests';
import { resolveEmailBlobContext } from '@/stores/email/routing';
import { clearUndoHistory, undoHistory } from '@/lib/undo-history';
import { useEmailStore } from '@/stores/email-store';
import { runInitialDataLoad } from '@/stores/email/folder-list';
import { usePluginStore } from '@/stores/plugin-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { useUIStore } from '@/stores/ui-store';

// A link opens a message inside the running app, over whatever is on screen,
// and the reader's buttons go on from there.

vi.mock('next/dynamic', async () => (await import('./helpers/mail-app-mocks')).lazyDynamic());
const seen = vi.hoisted(() => ({ list: null as Record<string, unknown> | null, sidebar: null as Record<string, unknown> | null, reader: null as Record<string, unknown> | null, conversation: null as Record<string, unknown> | null, history: null as Record<string, unknown> | null }));
vi.mock('@/components/email/email-viewer', () => ({ EmailViewer: (props: Record<string, unknown>) => { seen.reader = props; return <div>reader</div>; } }));
vi.mock('@/components/email/thread-conversation-view', () => ({ ThreadConversationView: (props: Record<string, unknown>) => { seen.conversation = props; return <div>conversation</div>; } }));
vi.mock('@/components/email/email-list', () => ({ EmailList: (props: Record<string, unknown>) => { seen.list = props; return <div>message list</div>; } }));
vi.mock('@/components/layout/sidebar', () => ({ Sidebar: (props: Record<string, unknown>) => { seen.sidebar = props; return null; } }));
vi.mock('@/components/email/email-composer', () => ({ EmailComposer: () => null }));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/layout/mobile-header', () => ({ MobileHeader: () => null }));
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
vi.mock('@/hooks/use-browser-navigation', () => ({ useBrowserNavigation: (props: Record<string, unknown>) => { seen.history = props; } }));
const screenSize = vi.hoisted(() => ({ phone: false }));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: screenSize.phone, isTablet: false, isDesktop: !screenSize.phone }),
  useMediaQuery: () => false,
  useIsDesktop: () => !screenSize.phone,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));

const { MailApp } = await import('../mail-app');

const mailbox = (id: string, role: string, account = 'own') => ({
  id: account === 'team' ? `team:${id}` : id, originalId: id, name: role, role, accountId: account, isShared: account === 'team',
  sortOrder: 0, totalEmails: 2, unreadEmails: 0, totalThreads: 2, unreadThreads: 0, isSubscribed: true,
}) as Mailbox;
const own = [mailbox('a', 'inbox'), mailbox('b', 'trash'), mailbox('c', 'archive')];
const team = [mailbox('a', 'inbox', 'team'), mailbox('b', 'trash', 'team'), mailbox('c', 'archive', 'team')];
/** A message as a login reads it: marked with where it is from. */
const message = (id: string, account = 'own', extra: Partial<Email> = {}) => markOrigin({
  id, threadId: `t-${id}`, subject: `${account} ${id}`, receivedAt: '2026-11-11T10:00:00Z', keywords: {}, mailboxIds: { a: true },
  from: [{ email: 'sam@example.org' }], to: [{ email: 'me@example.org' }], size: 10, ...extra,
}, mailOrigin('https://mail.example', account === 'team' ? 'own' : account, account)) as unknown as Email;
const withBody = (email: Email) => ({
  ...email, bodyValues: { 1: { value: email.subject } }, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }],
}) as unknown as Email;

/** A login whose own account is `account`; its answers come after `slow` ms. */
let slow = 0;
const clientOf = (account: string) => makeClientDouble({
  getAccountId: () => account, getMailboxes: async () => [...own, ...team],
  getEmails: async (_folder: string, owner?: string) => {
    await new Promise((resolve) => setTimeout(resolve, slow));
    return { emails: ['m1', 'm2'].map((id) => message(id, owner ?? account)), hasMore: false, total: 2 };
  },
  getEmail: async (id: string, owner?: string) => withBody(message(id, owner ?? account)),
  getThreadEmails: async (id: string, owner?: string) => [withBody(message(id.slice(2), owner ?? account))],
});
let client: ClientDouble;
let otherClient: ClientDouble;
const state = () => useEmailStore.getState();
const wait = (ms = 60) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const show = async (page = <MailApp />) => { render(page); await screen.findByText('message list', {}, { timeout: 8000 }); await wait(); };
const follow = async (link: MailDeepLink) => { await act(async () => { openMailLink(link, undefined, () => {}); }); await wait(); };
const toTeam: MailDeepLink = { kind: 'message', id: 'm1', ownerAccountId: 'team' };
const press = async (props: Record<string, unknown> | null, name: string, ...args: unknown[]) => {
  await act(async () => { void (props?.[name] as (...given: unknown[]) => unknown)(...args); });
  await wait();
};
const openConversation = async (id = 'm2') => {
  const latestEmail = state().emails.find((email) => email.id === id)!;
  await press(seen.list, 'onOpenConversation', { threadId: latestEmail.threadId, threadKey: latestEmail.threadId, latestEmail, emails: [latestEmail] });
};

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  useUIStore.setState({ activeView: 'list' });
  clearAllHooks();
  resetMailLinks();
  clearUndoHistory();
  forgetEmailPrefetches();
  forgetFolderLists();
  slow = 0;
  screenSize.phone = false;
  client = clientOf('own');
  otherClient = clientOf('other');
  const clients = new Map([['me', client], ['other', otherClient]]);
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client, activeAccountId: 'me', identities: [],
    getClientForAccount: ((id: string) => clients.get(id)) as never, getAllConnectedClients: (() => clients) as never,
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, mailLayout: 'split', deleteAction: 'trash', archiveMode: 'single', confirmDelete: false, returnToListAfterAction: false, markAsReadDelay: 0 } as never);
  useEmailStore.setState({
    ...useEmailStore.getInitialState(), emails: ['m1', 'm2'].map((id) => message(id)), selectedMailbox: 'a', mailboxes: [...own, ...team],
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchQuota: vi.fn().mockResolvedValue(undefined),
    fetchTagCounts: vi.fn().mockResolvedValue(undefined), refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
  } as never, true);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, '', '/'); });

/** The accounts m1 was marked read and put in the Trash in, `own` for the login's own. */
const sent = () => {
  const accounts = (calls: unknown[][]) => calls.filter(([id]) => id === 'm1').map((call) => call[2] ?? 'own');
  return { read: accounts(client.markAsRead.mock.calls), trash: accounts(client.moveToTrash.mock.calls) };
};

describe.each([['a phone', true], ['a desktop', false]])('a link on %s', (_name, phone) => {
  beforeEach(() => { screenSize.phone = phone; });

  it.each([['with its folder', { folderRef: 'inbox' }], ['without a folder', {}]])('marks the message read and deletes it in its account, %s', async (_how, folder) => {
    slow = 200;
    await show();
    await follow({ ...toTeam, ...folder });
    expect(state()).toMatchObject({ selectedMailbox: 'team:a', selectedEmail: { subject: 'team m1' } });
    await press(seen.reader, 'onDelete');
    expect(sent()).toEqual({ read: ['team'], trash: ['team'] });
  });

  const filed = () => [...client.moveEmail.mock.calls, ...client.batchMoveEmails.mock.calls, ...client.copyEmailAcrossAccounts.mock.calls];

  describe.each([['its folders', [...own, ...team]], ['only the own folders', own]])('with %s listed', (_listed, folders) => {
    it.each([['onMoveToMailbox', ['team:c']], ['onArchive', []]])('files a message the list does not hold in its account, %s', async (button, args) => {
      useEmailStore.setState({ mailboxes: folders });
      await show();
      await follow({ ...toTeam, id: 'm9' });
      // Its folders come later.
      useEmailStore.setState({ mailboxes: [...own, ...team] });
      await press(seen.reader, button, ...args);
      expect(filed()).toEqual([['m9', 'c', 'team']]);
    });
  });

  it('acts in its account when none of its folders is listed', async () => {
    useEmailStore.setState({ mailboxes: own });
    await show();
    await follow(toTeam);
    expect(state().selectedEmail?.subject).toBe('team m1');
    // Its folders come later.
    useEmailStore.setState({ mailboxes: [...own, ...team] });
    await press(seen.reader, 'onDelete');
    expect(sent()).toEqual({ read: ['team'], trash: ['team'] });
  });
});

describe.each([['a phone', true], ['a desktop', false]])('a link to a message of the folder that is open while its list still loads, on %s', (_name, phone) => {
  const flags = { $seen: true, $flagged: true };
  const filed = () => [...client.moveEmail.mock.calls, ...client.batchMoveEmails.mock.calls].map(([ids, to, account]) => [[ids].flat(), to, account]);
  beforeEach(() => {
    screenSize.phone = phone;
    client.getEmails.mockImplementation(() => new Promise(() => {}));
  });

  it.each([
    // The list of the folder before is still in: read and starred, in a conversation of its own.
    ['of another account', 'team:a', { ...toTeam, folderRef: 'inbox' }, 'team', message('m1', 'own', { threadId: 't-other', keywords: flags })],
    // The message is in both folders. Read and starred when the list of the one before came in, and not any more.
    ['in two folders', 'b', { kind: 'message', id: 'm1', folderRef: 'trash' }, undefined, message('m1', 'own', { mailboxIds: { a: true, b: true }, keywords: flags })],
  ] as [string, string, MailDeepLink, string | undefined, Email][])('acts on it as it is now, not on a row of the folder before: %s', async (_what, folder, link, account, row) => {
    if (!account) client.getEmail.mockImplementation(async (id: string) => withBody(message(id, 'own', { mailboxIds: { a: true, b: true } })));
    useEmailStore.setState({ emails: [row, message('m2')] });
    await show();
    await press(seen.sidebar, 'onMailboxSelect', folder);
    expect(state()).toMatchObject({ selectedMailbox: folder, oldRows: 'loading' });
    await follow(link);
    expect(state()).toMatchObject({ selectedMailbox: folder, selectedEmail: { id: 'm1', threadId: 't-m1' } });
    expect(client.markAsRead.mock.calls.map((call) => call.slice(0, 3))).toEqual([['m1', true, account]]);
    await press(seen.reader, 'onToggleStar');
    expect(client.toggleStar.mock.calls.map((call) => call.slice(0, 3))).toEqual([['m1', true, account]]);
    await press(seen.reader, 'onArchive');
    expect(filed()).toEqual([[['m1'], 'c', account]]);
    expect(client.getThread.mock.calls.filter(([id]) => id === 't-other')).toEqual([]);
    expect(state().selectedEmail).toBeNull();
  });
});

it('a message handed to the reader is opened from where it was read', async () => {
  await show();
  await press(seen.list, 'onEmailSelect', message('m1', 'team'));
  expect(client.getEmail.mock.calls.map((call) => call.slice(0, 2))).toEqual([['m1', 'team']]);
  expect(state().selectedEmail?.subject).toBe('team m1');
});

describe("a linked message that isn't of the list shown", () => {
  const row = () => state().emails.find((email) => email.id === 'm1')!;
  const changed = () => {
    const calls = (method: 'markAsRead' | 'toggleStar' | 'moveToTrash') => client[method].mock.calls.map((call) => [call[0], call[2]]);
    return { read: calls('markAsRead'), star: calls('toggleStar'), trash: calls('moveToTrash') };
  };
  beforeEach(async () => {
    // None of its folders is listed, so the list stays.
    useEmailStore.setState({ mailboxes: own });
    await show();
    await follow(toTeam);
    expect(state()).toMatchObject({ selectedMailbox: 'a', selectedEmail: { subject: 'team m1' } });
  });

  it('marks no row as the open one, and the row opens its own message', async () => {
    expect(seen.list?.selectedEmailKey).toBeUndefined();
    await press(seen.list, 'onEmailSelect', row());
    expect(state().selectedEmail?.subject).toBe('own m1');
    expect(seen.list?.selectedEmailKey).toBe('m1');
    expect(changed().read).toEqual([['m1', 'team'], ['m1', undefined]]);
  });

  it('shows the source of the row, not of the open message', async () => {
    const asked: Array<string | null> = [];
    const stop = useSourceRequestStore.subscribe(({ key }) => asked.push(key));
    await press(seen.list, 'onViewSource', row());
    stop();
    expect(asked).toEqual([actionKeyFor(row())]);
    expect(state().selectedEmail?.subject).toBe('own m1');
    useSourceRequestStore.setState({ key: null, unread: null });
  });

  it('stars, marks read and deletes the row and leaves the open message as it is', async () => {
    const open = state().selectedEmail;
    await press(seen.list, 'onToggleStar', row());
    await press(seen.list, 'onMarkAsRead', row(), true);
    await press(seen.list, 'onDelete', row());
    expect(changed()).toEqual({ read: [['m1', 'team'], ['m1', undefined]], star: [['m1', undefined]], trash: [['m1', undefined]] });
    expect(state().selectedEmail).toBe(open);
    expect(state().emails.map((email) => email.id)).toEqual(['m2']);
  });

  it('ticks nothing for the open message', () => {
    state().toggleEmailSelection(state().selectedEmail!);
    expect(state().selectedEmailKeys.size).toBe(0);
    // With no row to go on from, a range starts at the first one.
    state().extendSelection(1);
    expect([...state().selectedEmailKeys]).toEqual(['m1']);
  });
});

describe('a link while a conversation is open on a phone', () => {
  beforeEach(() => { screenSize.phone = true; });
  const covered = () => screen.queryByText('conversation') !== null;

  it.each([
    ['a message of another account', toTeam, 'team m1'],
    ['a message of the folder open', { kind: 'message', id: 'm1' }, 'own m1'],
  ] as [string, MailDeepLink, string][])('shows %s', async (_what, link, subject) => {
    await show();
    await openConversation();
    expect(covered()).toBe(true);
    await follow(link);
    expect(covered()).toBe(false);
    expect(screen.queryByText('reader')).not.toBeNull();
    expect((seen.reader?.email as Email).subject).toBe(subject);
    expect(useUIStore.getState().activeView).toBe('viewer');
  });

  it('leaves it for a folder, and drops what still loads of it', async () => {
    let late: (emails: Email[]) => void = () => {};
    client.getThreadEmails.mockImplementation(() => new Promise((resolve) => { late = resolve; }));
    await show();
    await openConversation();
    await follow({ kind: 'folder', ref: 'inbox', ownerAccountId: 'team' });
    expect(useUIStore.getState().activeView).toBe('list');
    await act(async () => { late([withBody(message('m2'))]); });
    await wait();
    expect(covered()).toBe(false);
  });
});

describe('a link while the folder of another login is open', () => {
  beforeEach(() => {
    useEmailStore.setState({ viewingAccountId: 'other', accountMailboxes: { other: own }, emails: ['m1', 'm2'].map((id) => message(id, 'other')) });
  });

  it('opens its message in the active login, with its folder', async () => {
    await show(<EmbeddedContext.Provider value><MailApp /></EmbeddedContext.Provider>);
    await follow({ kind: 'message', id: 'm1', folderRef: 'inbox' });
    expect(state()).toMatchObject({ viewingAccountId: null, selectedMailbox: 'a', selectedEmail: { subject: 'own m1' } });
    await press(seen.reader, 'onDelete');
    expect(sent()).toEqual({ read: ['own'], trash: ['own'] });
    expect(otherClient.markAsRead).not.toHaveBeenCalled();
    expect(otherClient.moveToTrash).not.toHaveBeenCalled();
  });
});

describe('the folder a link opens', () => {
  it.each([
    ['a folder', { kind: 'folder', ref: 'inbox' }],
    ['a message and its folder', { kind: 'message', id: 'm1', folderRef: 'inbox' }],
  ] as [string, MailDeepLink][])('is locked until its own list is in, over the folder of another login: %s', async (_what, link) => {
    useEmailStore.setState({ accountMailboxes: { other: own } });
    await show(<EmbeddedContext.Provider value><MailApp /></EmbeddedContext.Provider>);
    await press(seen.sidebar, 'onAccountMailboxSelect', 'other', 'a');
    expect(state().emails.map((email) => email.subject)).toEqual(['other m1', 'other m2']);
    forgetFolderLists();
    client.getEmail.mockImplementation(() => new Promise(() => {}));
    client.getEmails.mockImplementation(() => new Promise(() => {}));
    await follow(link);
    expect(state()).toMatchObject({ viewingAccountId: null, selectedMailbox: 'a', oldRows: 'loading' });
  });

  it.each([
    ['a folder', { kind: 'folder', ref: 'inbox', ownerAccountId: 'team' }],
    ['a message', toTeam],
    ['a message and its folder', { ...toTeam, folderRef: 'inbox' }],
  ] as [string, MailDeepLink][])('is shown itself, not a search in it: %s', async (_what, link) => {
    await show();
    await act(async () => { useEmailStore.setState({ searchQuery: 'report' }); });
    await follow(link);
    expect(state()).toMatchObject({ selectedMailbox: 'team:a', searchQuery: '' });
    expect(client.getEmails.mock.calls.map((call) => call.slice(0, 2))).toContainEqual(['a', 'team']);
    expect(client.searchEmails).not.toHaveBeenCalled();
  });
});

it('the newest of two links wins, whichever is in first', async () => {
  const late = new Map<string, (email: Email) => void>();
  client.getEmail.mockImplementation((id: string) => new Promise((resolve) => { late.set(id, resolve); }));
  await show();
  await follow({ kind: 'message', id: 'm1' });
  await follow({ kind: 'message', id: 'm2' });
  for (const id of ['m2', 'm1']) await act(async () => { late.get(id)!(withBody(message(id))); });
  await wait();
  expect(state().selectedEmail?.id).toBe('m2');
});

it('Back to another folder opens the message of that folder', async () => {
  await show();
  await follow({ ...toTeam, folderRef: 'inbox' });
  expect(state().selectedEmail?.subject).toBe('team m1');
  await act(async () => {
    void (seen.history?.onRestore as (entry: object) => unknown)({ mailboxId: 'a', emailId: 'm1', emailKey: 'm1', threadId: null, composerOpen: false, sidebarOpen: false, login: 'me' });
  });
  await wait();
  expect(state()).toMatchObject({ selectedMailbox: 'a', selectedEmail: { subject: 'own m1' } });
});

it.each([['a phone', true], ['a desktop', false]])('a linked message does not open in a login switched to meanwhile, on %s', async (_name, phone) => {
  screenSize.phone = phone;
  let late: (email: Email) => void = () => {};
  client.getEmail.mockImplementation(() => new Promise((resolve) => { late = resolve; }));
  await show();
  await follow({ kind: 'message', id: 'm1' });
  await act(async () => {
    clearAllStores();
    useAuthStore.setState({ activeAccountId: 'other', client: otherClient });
    useEmailStore.setState({ mailboxes: own, selectedMailbox: 'a', emails: [message('m1', 'other')] });
  });
  await act(async () => { late(withBody(message('m1'))); });
  await wait();
  expect(state().selectedEmail).toBeNull();
  expect(otherClient.markAsRead).not.toHaveBeenCalled();
});

describe('a link on its way while the open folder goes away by itself', () => {
  const inbox = (state: ReturnType<typeof useEmailStore.getState>) => ({ ...withoutGoneFolder(state), mailboxes: [...own, ...team].filter((folder) => folder.id !== 'c'), selectedMailbox: 'a' });
  const goesAway = () => act(async () => { useEmailStore.setState(inbox); });

  it.each([['the folder it names', { folderRef: 'c' }], ['one it does not name', {}]])('opens its message, %s', async (_which, names) => {
    let late: (email: Email) => void = () => {};
    client.getEmail.mockImplementation(() => new Promise((resolve) => { late = resolve; }));
    useEmailStore.setState({ selectedMailbox: 'c' });
    await show();
    await follow({ kind: 'message', id: 'm9', ...names });
    await goesAway();
    await act(async () => { late(withBody(message('m9'))); });
    await wait();
    expect(state()).toMatchObject({ selectedMailbox: 'a', selectedEmail: { id: 'm9' } });
  });

  it.each([
    ['goes on to its login', goesAway, true],
    ['stays closed when the user opened another folder', () => act(async () => { state().selectMailbox('b'); }), false],
    ['stays closed when the user opened a message after it', async () => { await goesAway(); await act(async () => { state().selectEmail(message('m2')); }); }, false],
  ])('%s once that is connected again', async (_what, meanwhile, goes) => {
    const switchAccount = vi.fn().mockResolvedValue(undefined);
    useAuthStore.setState({ switchAccount } as never);
    const account = (isConnected: boolean) => ({ id: 'other', cookieSlot: 1, isConnected, hasError: false });
    useAccountStore.setState({ accounts: [account(false)] } as never);
    useEmailStore.setState({ selectedMailbox: 'c', selectedEmail: withBody(message('m1')) });
    await show();
    await follow({ kind: 'message', id: 'm9', accountId: 'other' });
    await meanwhile();
    await act(async () => { useAccountStore.setState({ accounts: [account(true)] } as never); });
    await wait();
    expect(switchAccount).toHaveBeenCalledTimes(goes ? 1 : 0);
  });
});

it('a message found by the search is marked read in its account', async () => {
  screenSize.phone = true;
  let address = '';
  await openHit(
    { kind: 'mail', id: 'm1', localAccountId: 'me', jmapAccountId: 'team', title: 'team m1' } as never,
    { proShell: false, navigate: (path) => { address = path; } },
  );
  window.history.replaceState(null, '', address);
  const [path] = address.split('?');
  const segments = path.split('/mail/')[1].split('/');
  expect(parseMailPath(segments, new URLSearchParams(window.location.search))).toMatchObject(toTeam);
  await show(<MailApp linkSegments={segments} />);
  await wait();
  expect(state()).toMatchObject({ selectedMailbox: 'team:a', selectedEmail: { subject: 'team m1' } });
  expect(sent().read).toEqual(['team']);
});

it('a message linked into the unified inbox is deleted in its account', async () => {
  await show();
  await follow({ ...toTeam, folderRef: 'unified-inbox' });
  expect(state()).toMatchObject({ selectedMailbox: UNIFIED_MAILBOX_IDS.inbox, selectedEmail: { subject: 'team m1' } });
  await press(seen.reader, 'onDelete');
  expect(sent()).toEqual({ read: ['team'], trash: ['team'] });
});

describe('what the page shows and does around a linked message', () => {
  const junk = [mailbox('j', 'junk'), mailbox('j', 'junk', 'team')];
  /** Follows the link before the team's folders are listed; they come right after. */
  const followEarly = async (link: MailDeepLink = toTeam) => {
    useEmailStore.setState({ mailboxes: [...own, junk[0]] });
    await show();
    await follow(link);
    await act(async () => { useEmailStore.setState({ mailboxes: [...own, ...team, ...junk] }); });
  };
  /** The same in Tabs, with the inbox of another login open. */
  const followEarlyOverLogin = async () => {
    useEmailStore.setState({ viewingAccountId: 'other', accountMailboxes: { other: own }, mailboxes: own, emails: [message('m1', 'other')] });
    await show(<EmbeddedContext.Provider value><MailApp /></EmbeddedContext.Provider>);
    await follow({ ...toTeam, folderRef: 'inbox' });
    expect(state().selectedEmail?.subject).toBe('team m1');
    await act(async () => { useEmailStore.setState({ mailboxes: [...own, ...team, ...junk] }); });
  };
  const filed = () => [...client.moveEmail.mock.calls, ...client.batchMoveEmails.mock.calls].map((call) => [call[1], call[2] ?? 'own']);

  it('takes back "read" on a message the list does not hold', async () => {
    useSettingsStore.setState({ markAsReadDelay: -1 });
    await show();
    await follow({ ...toTeam, id: 'm9' });
    await press(seen.reader, 'onMarkAsRead', 'm9', true);
    expect(undoHistory()).toHaveLength(1);
  });

  it('keeps it open and offers no Undo when "unread" was refused', async () => {
    useSettingsStore.setState({ markAsReadDelay: -1, returnToListAfterAction: true } as never);
    client.getEmail.mockImplementation(async (id: string) => withBody(message(id, 'team', { keywords: { $seen: true } })));
    emailHooks.onBeforeEmailReadStateChange.register('test', () => false);
    await show();
    await follow({ ...toTeam, id: 'm9' });
    await press(seen.reader, 'onMarkAsRead', 'm9', false);
    expect(state().selectedEmail?.subject).toBe('team m9');
    expect(undoHistory()).toHaveLength(0);
  });

  it('archives it in its account beside the Archive of another', async () => {
    useEmailStore.setState({ selectedMailbox: 'c' });
    await followEarly();
    await press(seen.reader, 'onArchive');
    expect(client.copyEmailAcrossAccounts).not.toHaveBeenCalled();
    expect(filed()).toEqual([['c', 'team']]);
  });

  it('takes it out of Junk in its account beside the Junk of another', async () => {
    useEmailStore.setState({ selectedMailbox: 'j' });
    await followEarly();
    await press(seen.reader, 'onUndoSpam');
    expect(client.undoSpam.mock.calls.map((call) => call[2])).toEqual(['team']);
  });

  it('takes it out of Junk in its account over the folder of another login', async () => {
    await followEarlyOverLogin();
    await press(seen.reader, 'onUndoSpam');
    expect(client.undoSpam.mock.calls.map((call) => call[2])).toEqual(['team']);
    expect(otherClient.undoSpam).not.toHaveBeenCalled();
  });

  it.each([
    ['a search in all folders', { searchQuery: 'report', searchMailboxId: '' }],
    ['a tag', { selectedKeyword: 'work', selectedKeywordAccountId: null }],
  ])('leaves %s for the folder it is in, also when that is the one behind it', async (_what, view) => {
    useEmailStore.setState({ selectedMailbox: 'team:a', emails: [] });
    await show();
    await act(async () => { useEmailStore.setState(view as never); });
    await follow(toTeam);
    expect(state()).toMatchObject({ selectedMailbox: 'team:a', selectedKeyword: null, searchQuery: '', selectedEmail: { subject: 'team m1' } });
    expect(resolveEmailBlobContext(useEmailStore.getState, state().selectedEmail, client)).toMatchObject({ client, accountId: 'team' });
  });

  it('leaves the folder of another login when none of its own is listed', async () => {
    client.getEmail.mockImplementation(async (id: string) => withBody(message(id, 'team', { mailboxIds: { a: true, c: true } })));
    await followEarlyOverLogin();
    expect(state().viewingAccountId).toBeNull();
    if (seen.reader?.onRemoveFromFolder) await press(seen.reader, 'onRemoveFromFolder');
    expect(otherClient.removeEmailsFromMailbox).not.toHaveBeenCalled();
  });

  describe('a link to a conversation', () => {
    const thread = (ownerAccountId?: string): MailDeepLink => ({ kind: 'thread', id: 't-m1', ...(ownerAccountId ? { ownerAccountId } : {}) });

    it.each([['own', 'team:a', undefined], ['team', 'a', 'team']])('acts in the %s account on a phone', async (account, open, owner) => {
      screenSize.phone = true;
      useEmailStore.setState({ selectedMailbox: open });
      await show();
      await follow(thread(owner));
      await press((seen.conversation?.actions ?? null) as Record<string, unknown> | null, 'onDelete');
      expect(sent().trash).toEqual([account]);
    });

    it('acts in its account on a desktop when none of its folders is listed', async () => {
      await followEarly(thread('team'));
      expect(state().selectedEmail?.subject).toBe('team m1');
      await press(seen.reader, 'onDelete');
      expect(sent()).toEqual({ read: ['team'], trash: ['team'] });
    });

    it('does not open in a login switched to meanwhile', async () => {
      let late: (email: Email) => void = () => {};
      client.getEmail.mockImplementation(() => new Promise((resolve) => { late = resolve; }));
      await show();
      await follow(thread());
      await act(async () => {
        clearAllStores();
        useAuthStore.setState({ activeAccountId: 'other', client: otherClient });
        useEmailStore.setState({ mailboxes: own, selectedMailbox: 'a', emails: [message('m2', 'other')], isLoadingEmail: true });
      });
      await act(async () => { late(withBody(message('m1'))); });
      await wait();
      expect(state().selectedEmail).toBeNull();
      expect(state().isLoadingEmail).toBe(true);
    });

    it('does not open in a login switched to meanwhile on a phone either', async () => {
      screenSize.phone = true;
      let late: (emails: Email[]) => void = () => {};
      client.getThreadEmails.mockImplementation(() => new Promise((resolve) => { late = resolve; }));
      await show();
      await follow(thread());
      await act(async () => { useAuthStore.setState({ activeAccountId: 'other', client: otherClient }); });
      await act(async () => { late([withBody(message('m1'))]); });
      await wait();
      expect(screen.queryByText('conversation')).toBeNull();
    });
  });

  it.each([['onDelete', []], ['onMoveToMailbox', ['team:c']], ['onArchive', []]])('goes back to the list on a phone after %s of a message the list does not hold', async (button, args) => {
    screenSize.phone = true;
    await followEarly({ ...toTeam, id: 'm9' });
    expect(useUIStore.getState().activeView).toBe('viewer');
    await press(seen.reader, button, ...args);
    expect(state().selectedEmail).toBeNull();
    expect(useUIStore.getState().activeView).toBe('list');
  });
});

it('Back does not bring a message over a tag opened meanwhile', async () => {
  let late: (email: Email) => void = () => {};
  client.getEmail.mockImplementation(() => new Promise((resolve) => { late = resolve; }));
  await show();
  await act(async () => {
    void (seen.history?.onRestore as (entry: object) => unknown)({ mailboxId: 'a', emailId: 'm9', threadId: null, composerOpen: false, sidebarOpen: false, login: 'me' });
  });
  await act(async () => { state().selectKeyword('work'); });
  await act(async () => { late(withBody(message('m9'))); });
  await wait();
  expect(state().selectedEmail).toBeNull();
});

describe('a link that switches accounts', () => {
  const otherMailbox = (id: string, role: string) => ({
    id, originalId: id, name: role, role, accountId: 'other', isShared: false,
    sortOrder: 0, totalEmails: 2, unreadEmails: 0, totalThreads: 2, unreadThreads: 0, isSubscribed: true,
  }) as Mailbox;
  const otherFolders = [otherMailbox('oa', 'inbox'), otherMailbox('oc', 'archive')];

  it('loads the linked folder through the switched-to client when its snapshot is restored synchronously', async () => {
    await runInitialDataLoad(otherClient, async () => true);
    useAccountStore.setState({
      accounts: [
        { id: 'me', isConnected: true },
        { id: 'other', isConnected: true },
      ],
    } as never);
    useAuthStore.setState({
      switchAccount: vi.fn(async (accountId: string) => {
        if (accountId !== 'other') return;
        useAuthStore.setState({ activeAccountId: 'other', client: otherClient });
        useEmailStore.setState({
          mailboxes: otherFolders,
          selectedMailbox: 'oa',
          emails: [message('m1', 'other', { mailboxIds: { oa: true } })],
          oldRows: null,
        } as never);
      }),
    } as never);
    otherClient.getEmails.mockResolvedValue({
      emails: [message('m9', 'other', { mailboxIds: { oc: true } })],
      hasMore: false,
      total: 1,
    });

    await show();
    await follow({ kind: 'folder', ref: 'archive', accountId: 'other' });

    expect(state().selectedMailbox).toBe('oc');
    expect(otherClient.getEmails).toHaveBeenCalledTimes(1);
    expect(otherClient.getEmails.mock.calls[0][0]).toBe('oc');
    expect(state().oldRows).toBe(false);
    expect(state().emails.map((e) => e.id)).toEqual(['m9']);
  });

  it('opens the owning folder behind a message link without folderRef after switching accounts when folders arrive asynchronously', async () => {
    useAccountStore.setState({
      accounts: [
        { id: 'me', isConnected: true },
        { id: 'other', isConnected: true },
      ],
    } as never);
    useAuthStore.setState({
      switchAccount: vi.fn(async (accountId: string) => {
        if (accountId !== 'other') return;
        useAuthStore.setState({ activeAccountId: 'other', client: otherClient });
        useEmailStore.setState({
          mailboxes: [],
          selectedMailbox: '',
          emails: [],
          oldRows: false,
        } as never);
        setTimeout(() => {
          useEmailStore.setState({ mailboxes: otherFolders, selectedMailbox: 'oa' } as never);
        }, 20);
      }),
    } as never);
    otherClient.getEmail.mockResolvedValue(withBody(message('m9', 'other', { mailboxIds: { oc: true } })));
    otherClient.getEmails.mockResolvedValue({
      emails: [message('m9', 'other', { mailboxIds: { oc: true } })],
      hasMore: false,
      total: 1,
    });

    await show();
    await follow({ kind: 'message', id: 'm9', accountId: 'other' });

    expect(state().selectedEmail?.id).toBe('m9');
    expect(state().selectedMailbox).toBe('oc');
    expect(otherClient.getEmails).toHaveBeenCalled();
  });

  it('opens the owning folder behind a thread link after switching accounts when folders arrive asynchronously', async () => {
    useAccountStore.setState({
      accounts: [
        { id: 'me', isConnected: true },
        { id: 'other', isConnected: true },
      ],
    } as never);
    useAuthStore.setState({
      switchAccount: vi.fn(async (accountId: string) => {
        if (accountId !== 'other') return;
        useAuthStore.setState({ activeAccountId: 'other', client: otherClient });
        useEmailStore.setState({
          mailboxes: [],
          selectedMailbox: '',
          emails: [],
          oldRows: false,
        } as never);
        setTimeout(() => {
          useEmailStore.setState({ mailboxes: otherFolders, selectedMailbox: 'oa' } as never);
        }, 20);
      }),
    } as never);
    const archived = withBody(message('m9', 'other', { mailboxIds: { oc: true } }));
    otherClient.getThreadEmails.mockResolvedValue([archived]);
    otherClient.getEmail.mockResolvedValue(archived);
    otherClient.getEmails.mockResolvedValue({
      emails: [message('m9', 'other', { mailboxIds: { oc: true } })],
      hasMore: false,
      total: 1,
    });

    await show();
    await follow({ kind: 'thread', id: 't-m9', accountId: 'other' });

    expect(state().selectedEmail?.id).toBe('m9');
    expect(state().selectedMailbox).toBe('oc');
    expect(otherClient.getEmails).toHaveBeenCalled();
  });
});
