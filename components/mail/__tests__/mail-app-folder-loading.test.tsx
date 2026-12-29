import { act, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClientDouble, type ClientDouble } from '@/lib/__tests__/helpers/client-double';
import { clearAllStores, restoreAccount, snapshotAccount } from '@/lib/account-state-manager';
import { openMailLink, resetMailLinks } from '@/lib/desktop/mail-links';
import { forgetEmailPrefetches } from '@/lib/email-prefetch';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import { useRegisteredCommandGroups } from '@/lib/command-registry';
import { UNIFIED_MAILBOX_IDS, type Email, type Mailbox } from '@/lib/jmap/types';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useThemeStore } from '@/stores/theme-store';

// The rows of the folder before stay while the next folder's list loads. A
// key pressed by then is about the folder just opened, not about them.

vi.mock('next/dynamic', async () => (await import('./helpers/mail-app-mocks')).lazyDynamic());
const seen = vi.hoisted(() => ({ list: null as Record<string, unknown> | null, sidebar: null as Record<string, unknown> | null, reader: null as Record<string, unknown> | null, history: null as Record<string, unknown> | null }));
vi.mock('@/components/email/email-viewer', () => ({ EmailViewer: (props: Record<string, unknown>) => { seen.reader = props; return <div>reader</div>; } }));
vi.mock('@/components/email/email-list', () => ({ EmailList: (props: Record<string, unknown>) => { seen.list = props; return <div data-message-list="" tabIndex={0}>message list</div>; } }));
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
vi.mock('@/hooks/use-media-query', async () => (await import('./helpers/mail-app-mocks')).desktopScreen());
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));

const { MailApp } = await import('../mail-app');

const mailbox = (id: string, role?: string) => ({
  id, name: id, role, accountId: 'own', isShared: false, sortOrder: 0, totalEmails: 9, unreadEmails: 0, totalThreads: 9, unreadThreads: 0, isSubscribed: true,
}) as unknown as Mailbox;
const folders = [mailbox('inbox', 'inbox'), mailbox('trash', 'trash'), mailbox('archive', 'archive'), mailbox('projects')];
const message = (id: string, folder: string) => ({
  id, threadId: `t-${id}`, subject: id, receivedAt: '2026-11-11T10:00:00Z', keywords: { $seen: true }, mailboxIds: { [folder]: true },
  from: [{ email: 'sam@example.org' }], to: [{ email: 'me@example.org' }], size: 10,
}) as unknown as Email;
const lists: Record<string, Email[]> = { inbox: ['m1', 'm2', 'm3'].map((id) => message(id, 'inbox')), projects: ['p1', 'p2'].map((id) => message(id, 'projects')) };

let client: ClientDouble;
let listsArrive: () => Promise<void>;
const state = () => useEmailStore.getState();
const wait = (ms = 60) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const openFolder = async (id: string) => { await act(async () => { void (seen.sidebar?.onMailboxSelect as (id: string) => unknown)(id); }); await wait(); };
const press = async (key: string, over: KeyboardEventInit = {}) => {
  await act(async () => { screen.getByText('message list').dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...over })); });
  await wait();
};
const selectAll = () => press('a', { ctrlKey: true });
/** What Move does with the ticked messages. */
const moveTicked = async () => { await act(async () => { void state().batchMoveToMailbox(client, 'inbox'); }); await wait(); };
const moved = () => [client.removeEmailsFromMailbox, client.moveToTrash, client.moveEmail, client.batchMoveEmails, client.batchDeleteEmails, client.deleteEmail].flatMap((write) => write.mock.calls);

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  clearAllHooks();
  resetMailLinks();
  forgetEmailPrefetches();
  forgetFolderLists();
  const waiting: (() => void)[] = [];
  listsArrive = async () => { await act(async () => { for (const go of waiting.splice(0)) go(); }); await wait(); };
  client = makeClientDouble({
    getAccountId: () => 'own', getMailboxes: async () => folders,
    getEmails: async (folder: string) => {
      await new Promise<void>((resolve) => { waiting.push(resolve); });
      return { emails: lists[folder].map((email) => ({ ...email })), hasMore: false, total: lists[folder].length, state: 's1' };
    },
    // A folder read before is only asked for what changed since: nothing.
    hasClientFeature: (feature: string) => feature === 'emailChanges',
    getEmailChanges: async () => ({ created: [], updated: [], destroyed: [], newState: 's1', hasMoreChanges: false }),
    getEmail: async (id: string) => {
      const email = Object.values(lists).flat().find((e) => e.id === id)!;
      return { ...email, bodyValues: { 1: { value: id } }, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }] };
    },
  });
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client, activeAccountId: 'me', identities: [],
    getClientForAccount: ((id: string) => (id === 'me' ? client : undefined)) as never,
    getAllConnectedClients: (() => new Map([['me', client]])) as never,
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, keySet: 'bulwark', showConversationInReader: true, disableThreading: false, mailLayout: 'split', deleteAction: 'trash', confirmDelete: false, returnToListAfterAction: false, markAsReadDelay: -1 } as never);
  useEmailStore.setState({
    ...useEmailStore.getInitialState(), emails: lists.inbox.map((email) => ({ ...email })), selectedMailbox: 'inbox', mailboxes: folders,
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchQuota: vi.fn().mockResolvedValue(undefined),
    fetchTagCounts: vi.fn().mockResolvedValue(undefined), refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
  } as never, true);
  render(<MailApp />);
  await screen.findByText('message list', {}, { timeout: 8000 });
  await wait();
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); forgetFolderLists(); });

describe('while the list of the folder just opened loads', () => {
  it('nothing is ticked, deleted or moved', async () => {
    await openFolder('projects');
    expect(state().emails).toHaveLength(3);
    await selectAll();
    expect(state().selectedEmailKeys.size).toBe(0);
    await press('Delete');
    await moveTicked();
    expect(moved()).toEqual([]);
  });

  it('no message of the folder before opens', async () => {
    const row = state().emails[1];
    await openFolder('projects');
    await press('j');
    await act(async () => { void (seen.list?.onEmailSelect as (email: Email) => unknown)(row); });
    await wait();
    expect(state().selectedEmail).toBeNull();
    expect(client.getEmail).not.toHaveBeenCalled();
  });

  it.each(['onDelete', 'onArchive', 'onRemoveFromFolder'])('nothing opens after %s of a message in both folders', async (button) => {
    const both = { inbox: true, projects: true };
    client.getEmail.mockImplementation(async (id: string) => ({ ...message(id, 'inbox'), mailboxIds: both, bodyValues: { 1: { value: id } }, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }] }));
    await act(async () => { openMailLink({ kind: 'message', id: 'm2', folderRef: 'projects' }, undefined, () => {}); });
    await wait();
    expect(state()).toMatchObject({ selectedMailbox: 'projects', selectedEmail: { id: 'm2' } });
    client.getEmail.mockClear();
    await act(async () => { void (seen.reader?.[button] as () => unknown)(); });
    await wait();
    expect(moved()).toHaveLength(1);
    expect(state().selectedEmail).toBeNull();
    expect(client.getEmail).not.toHaveBeenCalled();
  });

  it.each([['u', 'markAsRead'], ['!', 'markAsSpam']] as const)('%s on the message a link opened leaves its conversation in the folder before', async (key, write) => {
    await act(async () => { useEmailStore.setState({ emails: state().emails.map((email) => ({ ...email, threadId: 't-m2' })) }); });
    await act(async () => { openMailLink({ kind: 'message', id: 'm2', folderRef: 'projects' }, undefined, () => {}); });
    await wait();
    expect(state()).toMatchObject({ selectedMailbox: 'projects', selectedEmail: { id: 'm2' } });
    await press(key);
    expect(client[write].mock.calls.map(([id]) => id)).toEqual(['m2']);
  });

  it('a mark set on a message of the folder before does not make its rows usable', async () => {
    const markRead = vi.fn();
    client.markAsRead.mockImplementation(() => new Promise<void>((resolve) => { markRead.mockImplementation(resolve); }));
    await act(async () => { void state().markAsRead(client, 'm2', false, 'm2'); });
    await openFolder('projects');
    await act(async () => { markRead(); });
    await selectAll();
    expect(state().selectedEmailKeys.size).toBe(0);
  });

  it('a message asked for by its id does not show the row of the folder before', async () => {
    // The reader shows a message alone at once then, from its row.
    await act(async () => { useSettingsStore.setState({ showConversationInReader: false } as never); });
    await openFolder('projects');
    client.getEmail.mockImplementation(() => new Promise(() => {}));
    await act(async () => { void (seen.list?.onEmailSelect as (email: { id: string }) => unknown)({ id: 'm2' }); });
    await wait();
    expect(client.getEmail).toHaveBeenCalled();
    expect(state().selectedEmail).toBeNull();
  });

  it('the key that unfolds all conversations asks for none of the folder before', async () => {
    await act(async () => { useSettingsStore.setState({ keySet: 'thunderbird', showConversationInReader: false } as never); });
    await act(async () => { useEmailStore.setState({ emails: state().emails.map((email) => ({ ...email, threadId: 't-m1' })), threadEmailCounts: new Map([['t-m1', 3]]) }); });
    await openFolder('projects');
    await press('*', { shiftKey: true });
    expect(client.getThreadEmails).not.toHaveBeenCalled();
    await listsArrive();
    await act(async () => { useEmailStore.setState({ threadEmailCounts: new Map([['t-p1', 2]]) }); });
    await press('*', { shiftKey: true });
    expect(client.getThreadEmails.mock.calls.map(([id]) => id)).toEqual(['t-p1']);
  });

  it('nor when its login is come back to, which shows that it loads', async () => {
    await openFolder('projects');
    snapshotAccount('me');
    await act(async () => { clearAllStores(); useAuthStore.setState({ activeAccountId: 'other', client: makeClientDouble({ getAccountId: () => 'theirs' }) }); });
    await act(async () => { restoreAccount('me'); useAuthStore.setState({ activeAccountId: 'me', client }); });
    await wait();
    expect(state()).toMatchObject({ selectedMailbox: 'projects', isLoading: true, oldRows: 'loading' });
    await listsArrive();
    expect(state()).toMatchObject({ isLoading: false, oldRows: false });
    expect(state().emails.map((email) => email.id)).toEqual(['p1', 'p2']);
  });

  it('the folder is read through the client that takes over meanwhile, also when nothing changed since its list was saved', async () => {
    // Started offline from the saved list: the folder was left and is opened again when the connection is there.
    await act(async () => { useEmailStore.setState({ emailListSync: { state: 's1', accountId: 'own', mailboxId: 'inbox' }, mailboxSyncStates: { own: 'f1' } }); });
    await openFolder('projects');
    await openFolder('inbox');
    expect(state()).toMatchObject({ selectedMailbox: 'inbox', oldRows: 'loading' });
    const connected = makeClientDouble({
      getAccountId: () => 'own', getMailboxes: async () => folders, isPushStreamLive: () => true, getKnownState: (type: string) => (type === 'Mailbox' ? 'f1' : 's1'),
      getEmails: async (folder: string) => ({ emails: lists[folder], hasMore: false, total: lists[folder].length, state: 's1' }),
    });
    await act(async () => { useAuthStore.setState({ client: connected, getClientForAccount: (() => connected) as never }); });
    await wait();
    await listsArrive();
    expect(state()).toMatchObject({ isLoading: false, oldRows: false, listError: null });
    expect(state().emails.map((email) => email.id)).toEqual(['m1', 'm2', 'm3']);
  });

  it('Back to one of its messages does not take the row of the folder before', async () => {
    await openFolder('projects');
    client.getEmail.mockImplementation(() => new Promise(() => {}));
    await act(async () => {
      void (seen.history?.onRestore as (entry: object) => unknown)({ mailboxId: 'projects', emailId: 'm1', threadId: null, composerOpen: false, sidebarOpen: false, login: 'me' });
    });
    await wait();
    expect(client.getEmail).toHaveBeenCalledWith('m1', undefined);
    expect(state().selectedEmail).toBeNull();
  });

  it("the palette's Move dialog for a message of the folder before closes", async () => {
    await act(async () => { state().selectEmail(state().emails[0]); });
    const { result } = renderHook(() => useRegisteredCommandGroups());
    act(() => result.current.flatMap((group) => group.commands).find((command) => command.id === 'move')!.run());
    await screen.findByTestId('move-filter');
    await openFolder('projects');
    expect(screen.queryByTestId('move-filter')).toBeNull();
  });

  it('that is a merged view whose logins can not be asked, the list says so', async () => {
    const clients = vi.fn(() => new Map([['me', client]]));
    await act(async () => { useAuthStore.setState({ getAllConnectedClients: clients as never }); });
    await act(async () => {
      clients.mockImplementationOnce(() => { throw new Error('broken'); });
      await (seen.sidebar?.onMailboxSelect as (id: string) => Promise<unknown>)(UNIFIED_MAILBOX_IDS.inbox).catch(() => {});
    });
    expect(state()).toMatchObject({ emails: [], isLoading: false, listError: 'broken', oldRows: 'left' });
  });

  describe.each([['the unified inbox', UNIFIED_MAILBOX_IDS.inbox], ['All mail', '__cross_all__']])('that is %s, and its logins are still asked for their folders', (_name, id) => {
    let foldersArrive: () => Promise<void>;
    beforeEach(async () => {
      const asked: Array<(list: Mailbox[]) => void> = [];
      foldersArrive = async () => { expect(asked).not.toEqual([]); await act(async () => { for (const give of asked) give(folders); }); await wait(); };
      for (const ask of [client.getMailboxes, client.getAllMailboxes]) ask.mockImplementation(() => new Promise((resolve) => { asked.push(resolve); }));
      useAccountStore.setState({ accounts: [{ id: 'me', label: 'Me', email: 'me@example.org', isConnected: true }] } as never);
      await openFolder(id);
    });
    afterEach(() => { useAccountStore.setState({ accounts: [] }); });

    it('the list says that it loads, and nothing is ticked', async () => {
      expect(state()).toMatchObject({ selectedMailbox: id, isUnifiedView: true, isLoading: true });
      expect(state().emails).toHaveLength(3);
      await selectAll();
      expect(state().selectedEmailKeys.size).toBe(0);
      await foldersArrive();
      await listsArrive();
      expect(state()).toMatchObject({ isLoading: false, oldRows: false });
    });

    it('is not opened in a login switched to meanwhile', async () => {
      await act(async () => {
        clearAllStores();
        useAuthStore.setState({ activeAccountId: 'other' });
        useEmailStore.setState({ mailboxes: folders, selectedMailbox: 'inbox', emails: lists.inbox });
      });
      await foldersArrive();
      expect(state()).toMatchObject({ selectedMailbox: 'inbox', isUnifiedView: false });
    });

    it('another folder opened meanwhile stays open', async () => {
      await openFolder('projects');
      await foldersArrive();
      await selectAll();
      expect(state().selectedEmailKeys.size).toBe(0);
      await listsArrive();
      expect(state()).toMatchObject({ selectedMailbox: 'projects', isUnifiedView: false, isLoading: false });
      await selectAll();
      expect([...state().selectedEmailKeys]).toEqual(['p1', 'p2']);
    });
  });

  it('nor do plugins that draw them anew', async () => {
    emailHooks.onEmailsFetched.register('test', (emails: unknown) => (emails as Email[]).map((email) => ({ ...email })));
    const before = state().emails;
    await openFolder('projects');
    await act(async () => { window.dispatchEvent(new Event('plugin:rerender-fetched-emails')); });
    await wait();
    expect(state().emails).not.toBe(before);
    await selectAll();
    expect(state().selectedEmailKeys.size).toBe(0);
  });
});

describe('the rows can be used', () => {
  it('as soon as they are in', async () => {
    await openFolder('projects');
    await listsArrive();
    await selectAll();
    expect([...state().selectedEmailKeys]).toEqual(['p1', 'p2']);
    await press('Delete');
    expect(client.batchMoveEmails.mock.calls.map(([ids, to]) => [ids, to])).toEqual([[['p1', 'p2'], 'trash']]);
  });

  it('and are moved then', async () => {
    await openFolder('projects');
    await listsArrive();
    await selectAll();
    await moveTicked();
    expect(client.batchMoveEmails.mock.calls.map(([ids, to]) => [ids, to])).toEqual([[['p1', 'p2'], 'inbox']]);
  });

  it('at once in a folder opened before, also gone back to before the next was in', async () => {
    await openFolder('projects');
    await listsArrive();
    await openFolder('inbox');
    await listsArrive();
    await openFolder('projects');
    await selectAll();
    expect([...state().selectedEmailKeys]).toEqual(['p1', 'p2']);
    await openFolder('trash');
    await openFolder('projects');
    await selectAll();
    expect([...state().selectedEmailKeys]).toEqual(['p1', 'p2']);
  });

  it.each([
    ['a search', () => { void state().searchEmails(client, 'report'); }],
    ['a tag', () => { void (seen.sidebar?.onTagSelect as (tag: string) => unknown)('work'); }],
  ])('back in a folder from %s that has no answer yet', async (_what, leave) => {
    client.searchEmails.mockImplementation(() => new Promise(() => {}));
    client.advancedSearchEmails.mockImplementation(() => new Promise(() => {}));
    await openFolder('projects');
    await listsArrive();
    await act(async () => { leave(); });
    await wait();
    await openFolder('projects');
    await listsArrive();
    expect(state().emails.map((email) => email.id)).toEqual(['p1', 'p2']);
    await selectAll();
    expect([...state().selectedEmailKeys]).toEqual(['p1', 'p2']);
  });
});
