import React, { Suspense, lazy } from 'react';
import { act, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clients, put, servers, signInBoth, where, writes } from '@/lib/__tests__/helpers/two-logins';
import { evictAll } from '@/lib/account-state-manager';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { bumpStoreEpoch } from '@/lib/store-epoch';
import { EmbeddedContext } from '@/hooks/use-is-embedded';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { usePluginStore } from '@/stores/plugin-store';
import { usePolicyStore } from '@/stores/policy-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { useUIStore } from '@/stores/ui-store';

// The page with the real sidebar, list header, store and JMAP client in the Pro layout: `me` is
// signed in and shown first, `them` below it, and every folder id is in both.

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
vi.mock('next-intl', () => ({
  useTranslations: (scope?: string) => {
    const t = (key: string, values?: Record<string, unknown>) => `${scope ? `${scope}.` : ''}${key}${values ? ` ${JSON.stringify(values)}` : ''}`;
    return Object.assign(t, { rich: t, raw: t, has: () => true });
  },
  useLocale: () => 'en',
  useFormatter: () => ({ dateTime: String, relativeTime: String, number: String }),
}));
vi.mock('@/components/email/email-viewer', () => ({ EmailViewer: () => null }));
vi.mock('@/components/email/email-composer', () => ({ EmailComposer: () => null }));
vi.mock('@/components/email/email-list', () => ({ EmailList: () => null }));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/layout/mobile-header', () => ({ MobileHeader: () => null }));
vi.mock('@/components/email/message-list-tabs', () => ({ useMessageListPanelProps: (id: string) => ({ id }), MessageListTabs: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({ useTour: () => ({ activeTour: null, registerStep: vi.fn() }) }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }), fetchConfig: async () => ({ settingsSyncEnabled: false }) }));
vi.mock('@/hooks/use-identity-sync', () => ({ useIdentitySync: () => {} }));
vi.mock('@/hooks/use-pro-multi-account-identities', () => ({ useProMultiAccountIdentities: () => [] }));
vi.mock('@/hooks/use-pro-multi-account-mailboxes', () => ({ useProMultiAccountMailboxes: () => {} }));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => null, canWopiOpen: () => false }));
vi.mock('@/hooks/use-browser-navigation', () => ({ useBrowserNavigation: () => {} }));
vi.mock('@/hooks/use-media-query', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/hooks/use-media-query')>(),
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
  useIsDesktop: () => true,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));
vi.mock('@/hooks/use-mailbox-drop', () => ({ useMailboxDrop: () => ({ dropHandlers: {}, isValidDropTarget: false, isInvalidDropTarget: false }) }));
vi.mock('@/hooks/use-tag-drop', () => ({ useTagDrop: () => ({ dropHandlers: {}, isValidDropTarget: false }) }));
vi.mock('@/components/email/rules-menu', () => ({ FolderRulesSubMenu: () => null }));

const { MailApp } = await import('@/components/mail/mail-app');

// Whole pages on a busy machine.
configure({ asyncUtilTimeout: 4000 });
vi.setConfig({ testTimeout: 20_000 });

const initialEmail = useEmailStore.getState();
const initialAuth = useAuthStore.getState();
const mail = () => useEmailStore.getState();
const toasts = () => useToastStore.getState().toasts.map(({ type, title }) => `${type} ${title}`);
/** The row of a folder in the sidebar: the active login's comes first. */
const row = (id: string, login: 'me' | 'them' = 'me') => screen.queryAllByTestId('folder-row').filter((el) => el.getAttribute('data-mailbox-id') === id)[login === 'me' ? 0 : 1];
const question = () => screen.findByRole('alertdialog');
const M = 'mailbox_context_menu';

/** The page with a folder of `them` open. */
async function openTheirs(folder: string) {
  render(<EmbeddedContext.Provider value={true}><MailApp /></EmbeddedContext.Provider>);
  await waitFor(() => expect(row(folder, 'them')).toBeTruthy());
  fireEvent.click(row(folder, 'them')!.querySelector('button:not([aria-expanded])')!);
  await waitFor(() => expect(mail()).toMatchObject({ viewingAccountId: 'them', selectedMailbox: folder, isLoading: false }));
}
/** Picks an entry of the sidebar's menu on one of `me`'s folders. */
async function pick(folder: string, entry: string) {
  fireEvent.contextMenu(row(folder)!, { clientX: 20, clientY: 20 });
  fireEvent.click(entry.startsWith('mailbox-') ? await screen.findByTestId(entry) : await screen.findByText(entry));
}
/** Starts a new folder from the heading of `me`'s folders. */
async function newFolder() {
  fireEvent.contextMenu(screen.getByText('me'), { clientX: 20, clientY: 20 });
  fireEvent.click(await screen.findByTestId('mailbox-new-folder'));
}
/** Picks an entry of the list header's ⋮, which is about the open folder. */
async function pickInHeader(entry: string) {
  fireEvent.click(await screen.findByTestId('mail-folder-menu'));
  fireEvent.click(entry.startsWith('mail-') ? await screen.findByTestId(entry) : await screen.findByText(entry));
}
const answer = async (button: string) => { fireEvent.click(within(await question()).getByRole('button', { name: button })); };
async function type(name: string) {
  const field = await screen.findByRole('textbox');
  fireEvent.change(field, { target: { value: name } });
  fireEvent.submit(field.closest('form')!);
}
/** Lets everything that was started come to an end. */
const settle = () => act(async () => { for (let i = 0; i < 20; i++) await new Promise((done) => setTimeout(done, 0)); });

beforeEach(async () => {
  clearAllHooks(); evictAll();
  vi.spyOn(usePolicyStore.getState(), 'fetchPolicy').mockResolvedValue(undefined);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  localStorage.setItem('bulwark-demo-simulate', 'off');
  localStorage.setItem('sidebarSharedExpanded', 'true');
  localStorage.setItem('sidebarExpandedSharedAccounts', JSON.stringify(['shared-account-team']));
  signInBoth();
  for (const login of ['me', 'them'] as const) {
    for (const account of ['own', 'team'] as const) {
      // Two in `me`'s folders, one in `them`'s, so a count tells whose it is.
      for (const id of login === 'me' ? ['1', '2'] : ['1']) {
        put(`trash${id}`, ['trash'], { login, account, seen: false });
        put(`work${id}`, ['work'], { login, account, seen: false });
        put(`old${id}`, ['old'], { login, account, seen: false });
      }
    }
  }
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  useSettingsStore.setState({ enableUnifiedMailbox: false, interfaceLayout: 'default', mailLayout: 'split', simpleMode: false, hideAccountSwitcher: true, deleteAction: 'trash' } as never);
  useUIStore.setState({ activeView: 'list', sidebarOpen: false, sidebarCollapsed: false, sidebarWidth: 256, compactSidebarExpanded: false, isMobile: false, isCompact: false, isDesktop: true });
  useEmailStore.setState({
    ...initialEmail, searchFilters: { ...DEFAULT_SEARCH_FILTERS },
    mailboxes: await clients.me.getAllMailboxes(), accountMailboxes: { them: await clients.them.getMailboxes() }, selectedMailbox: 'inbox',
  }, true);
  servers.me.calls = []; servers.them.calls = [];
});
afterEach(() => {
  clearAllHooks(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  useAuthStore.setState(initialAuth, true);
});

describe("the folder list's menu, with a folder of another login open", () => {
  it('empties the Trash it names, and shows it', async () => {
    await openTheirs('trash');
    await pick('trash', 'mailbox-empty');
    expect(await question()).toHaveTextContent('mail_p2_folders.empty_trash_confirm {"count":2}');
    await answer('mail_p2_folders.empty_trash');
    await waitFor(() => expect(toasts()).toEqual([`success ${M}.toast_emptied`]));
    expect(writes()).toEqual(['me own Email/set {"destroy":["trash1","trash2"]}']);
    expect(mail()).toMatchObject({ viewingAccountId: null, selectedMailbox: 'trash' });
  });

  it('moves the mail of the folder it names to the Trash of the same login', async () => {
    await openTheirs('work');
    await pick('work', 'mailbox-empty-folder');
    expect(await question()).toHaveTextContent('{"folder":"work","count":2}');
    await answer('mail_p2_folders.empty_folder_move');
    await waitFor(() => expect(where('work2')).toEqual(['trash']));
    expect(where('work1', 'them')).toEqual(['work']);
    expect(writes().filter((write) => !write.startsWith('me own '))).toEqual([]);
  });

  it.each([['its own', 'work', 'own'], ['a shared', 'team:work', 'team']])('deletes %s folder with its mail', async (_whose, folder, account) => {
    await openTheirs('work');
    await pick(folder, 'mailbox-delete');
    expect(await question()).toHaveTextContent('delete_confirm_message {"name":"work"}');
    await answer(`${M}.delete_folder`);
    await waitFor(async () => expect(await question()).toHaveTextContent('delete_with_contents_message {"name":"work","count":2}'));
    await answer(`${M}.delete_with_contents_confirm`);
    await waitFor(() => expect(toasts()).toEqual([`success ${M}.toast_folder_deleted`]));
    expect(writes()).toEqual([
      `me ${account} Mailbox/set {"destroy":["work"]}`,
      `me ${account} Mailbox/set {"destroy":["work"],"onDestroyRemoveEmails":true}`,
    ]);
  });

  it.each([['its own', 'work', 'own'], ['a shared', 'team:work', 'team']])('renames %s folder', async (_whose, folder, account) => {
    await openTheirs('work');
    await pick(folder, 'mailbox-rename');
    await type('Jobs');
    await waitFor(() => expect(toasts()).toEqual([`success ${M}.toast_folder_renamed`]));
    expect(writes()).toEqual([`me ${account} Mailbox/set {"update":{"work":{"name":"Jobs"}}}`]);
  });

  it.each([['its own', 'work', 'own'], ['a shared', 'team:work', 'team']])('creates a subfolder in %s folder', async (_whose, folder, account) => {
    await openTheirs('work');
    await pick(folder, 'mailbox-new-subfolder');
    await type('Jobs');
    await waitFor(() => expect(toasts()).toEqual([`success ${M}.toast_folder_created`]));
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatch(new RegExp(`^me ${account} Mailbox/set .*"name":"Jobs".*"parentId":"work"`));
  });

  it('creates a folder in the login it belongs to', async () => {
    await openTheirs('work');
    await newFolder();
    await type('Jobs');
    await waitFor(() => expect(toasts()).toEqual([`success ${M}.toast_folder_created`]));
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatch(/^me own Mailbox\/set .*"name":"Jobs"/);
    expect(mail()).toMatchObject({ viewingAccountId: null, selectedMailbox: 'inbox' });
  });

  it.each([['its own', 'work', 'own'], ['a shared', 'team:work', 'team']])('marks %s folder as read', async (_whose, folder, account) => {
    await openTheirs('work');
    await pick(folder, `${M}.mark_folder_read`);
    await waitFor(() => expect(toasts()).toEqual([`success ${M}.toast_marked_read_count {"count":2}`]));
    expect(writes()).toEqual([`me ${account} Email/set {"update":{"work1":{"keywords/$seen":true},"work2":{"keywords/$seen":true}}}`]);
  });

  it('marks a folder and those below it as read', async () => {
    await openTheirs('work');
    await pick('trash', `${M}.mark_folder_tree_read`);
    await waitFor(() => expect(toasts()).toEqual([`success ${M}.toast_marked_read_count {"count":4}`]));
    expect(writes()).toEqual([
      'me own Email/set {"update":{"trash1":{"keywords/$seen":true},"trash2":{"keywords/$seen":true}}}',
      'me own Email/set {"update":{"old1":{"keywords/$seen":true},"old2":{"keywords/$seen":true}}}',
    ]);
  });

  it('reaches the login while its folders and mail are still on their way', async () => {
    await openTheirs('trash');
    let release!: () => void;
    const answered = new Promise<void>((done) => { release = done; });
    servers.me.waits = (methods) => (methods.some((method) => method.endsWith('/get') || method.endsWith('/query')) ? answered : undefined);
    await pick('work', 'mailbox-rename');
    await type('Jobs');
    await waitFor(() => expect(toasts()).toEqual([`success ${M}.toast_folder_renamed`]));
    expect(writes()).toEqual(['me own Mailbox/set {"update":{"work":{"name":"Jobs"}}}']);
    release();
    await settle();
  });

  it('creates no folder while the list of its login is not there', async () => {
    await openTheirs('work');
    act(() => { useEmailStore.setState({ mailboxes: [] }); });
    await newFolder();
    await waitFor(() => expect(toasts()).toEqual([`error ${M}.toast_error_create`]));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(writes()).toEqual([]);
  });
});

describe('a question about a folder', () => {
  const browseTheirs = () => act(async () => { mail().selectAccountMailbox('them', 'work'); });

  it.each([
    ['a new name', () => pick('work', 'mailbox-rename')],
    ['a new subfolder', () => pick('work', 'mailbox-new-subfolder')],
    ['a new folder', newFolder],
  ])('about %s counts for nothing once another login is shown', async (_what, ask) => {
    await openTheirs('work');
    await ask();
    await screen.findByRole('textbox');
    await browseTheirs();
    await type('Jobs');
    await settle();
    expect(writes()).toEqual([]);
  });

  it.each([
    ['emptying', 'trash', 'mailbox-empty', 'mail_p2_folders.empty_trash'],
    ['deleting', 'work', 'mailbox-delete', `${M}.delete_folder`],
  ])('about %s counts for nothing after the login was switched there and back', async (_what, folder, entry, yes) => {
    await openTheirs('work');
    await pick(folder, entry);
    await question();
    bumpStoreEpoch();
    await answer(yes);
    await settle();
    expect(writes()).toEqual([]);
  });

  it.each([
    ['emptying', 'trash', 'mailbox-empty'],
    ['deleting', 'work', 'mailbox-delete'],
  ])('about %s goes once another login is shown', async (_what, folder, entry) => {
    await openTheirs('work');
    await pick(folder, entry);
    await question();
    await browseTheirs();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await settle();
    expect(writes()).toEqual([]);
  });

  it.each([
    ['emptying', 'trash', 'mailbox-empty', () => answer('mail_p2_folders.empty_trash')],
    ['deleting', 'work', 'mailbox-delete', () => answer(`${M}.delete_folder`)],
    ['a new name for', 'work', 'mailbox-rename', () => type('Jobs')],
    ['a new subfolder in', 'work', 'mailbox-new-subfolder', () => type('Jobs')],
  ])('about %s a folder counts for nothing once its login no longer lists it', async (_what, folder, entry, yes) => {
    await openTheirs('work');
    await pick(folder, entry);
    await waitFor(() => expect(screen.queryByRole('alertdialog') ?? screen.queryByRole('textbox')).toBeTruthy());
    act(() => { useEmailStore.setState(({ mailboxes }) => ({ mailboxes: mailboxes.filter(({ id }) => id !== folder) })); });
    await yes();
    await settle();
    expect(writes()).toEqual([]);
  });

  it('about the mail in a folder counts for nothing after the login was switched there and back', async () => {
    await openTheirs('work');
    await pick('work', 'mailbox-delete');
    await answer(`${M}.delete_folder`);
    await waitFor(async () => expect(await question()).toHaveTextContent('delete_with_contents_message'));
    bumpStoreEpoch();
    await answer(`${M}.delete_with_contents_confirm`);
    await settle();
    expect(writes()).toEqual(['me own Mailbox/set {"destroy":["work"]}']);
  });

  it('about the mail in a folder goes once another login is shown', async () => {
    await openTheirs('work');
    await pick('work', 'mailbox-delete');
    await answer(`${M}.delete_folder`);
    await waitFor(async () => expect(await question()).toHaveTextContent('delete_with_contents_message'));
    await browseTheirs();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await settle();
    expect(writes()).toEqual(['me own Mailbox/set {"destroy":["work"]}']);
  });

  it.each([
    ['emptying', 'trash', 'mailbox-empty', 'mail_p2_folders.empty_trash', 'onBeforeMailboxEmpty'],
    ['deleting', 'work', 'mailbox-delete', `${M}.delete_folder`, 'onBeforeMailboxDelete'],
  ] as const)('about %s counts for nothing when another login is shown while a plugin is asked', async (_what, folder, entry, yes, hook) => {
    const plugin = vi.fn(async () => { mail().selectAccountMailbox('them', folder); return true; });
    emailHooks[hook].register('test', plugin);
    await openTheirs('work');
    await pick(folder, entry);
    await answer(yes);
    await waitFor(() => expect(plugin).toHaveBeenCalled());
    await settle();
    expect(writes()).toEqual([]);
  });

  it('about the mail in a folder is not asked once another login is shown', async () => {
    await openTheirs('work');
    servers.me.instead = (method) => {
      if (method === 'Mailbox/set') mail().selectAccountMailbox('them', 'work');
      return undefined;
    };
    await pick('work', 'mailbox-delete');
    await answer(`${M}.delete_folder`);
    await waitFor(() => expect(toasts()).toEqual([`error ${M}.toast_error_delete`]));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(writes()).toEqual(['me own Mailbox/set {"destroy":["work"]}']);
  });
});

describe("the list header's menu", () => {
  it('names and empties the Trash that is open', async () => {
    await openTheirs('trash');
    await pickInHeader('mail-empty-folder');
    expect(await question()).toHaveTextContent('mail_p2_folders.empty_trash_confirm {"count":1}');
    await answer('mail_p2_folders.empty_trash');
    await waitFor(() => expect(toasts()).toEqual([`success ${M}.toast_emptied`]));
    expect(writes()).toEqual(['them own Email/set {"destroy":["trash1"]}']);
    expect(mail()).toMatchObject({ viewingAccountId: 'them', selectedMailbox: 'trash' });
  });

  it('goes by what the open folder is, not by the folder with its id in another login', async () => {
    servers.them.roles.own.trash = null; servers.them.roles.own.work = 'trash';
    useEmailStore.setState({ accountMailboxes: { them: await clients.them.getMailboxes() } });
    await openTheirs('work');
    fireEvent.click(await screen.findByTestId('mail-folder-menu'));
    expect(await screen.findByTestId('mail-empty-folder')).toHaveTextContent('mail_p2_folders.empty_trash');
    fireEvent.click(screen.getByTestId('mail-empty-folder'));
    expect(await question()).toHaveTextContent('mail_p2_folders.empty_trash_confirm {"count":1}');
    await answer('mail_p2_folders.empty_trash');
    await waitFor(() => expect(writes()).toEqual(['them own Email/set {"destroy":["work1"]}']));
  });

  it.each([['read', true], ['unread', false]])('offers to mark a folder with %s mail as read by its own count', async (_what, seen) => {
    // The other way round in `me`'s folder.
    servers.them.mail.own.work1.seen = seen;
    for (const id of ['work1', 'work2']) servers.me.mail.own[id].seen = !seen;
    useEmailStore.setState({ mailboxes: await clients.me.getAllMailboxes(), accountMailboxes: { them: await clients.them.getMailboxes() } });
    await openTheirs('work');
    fireEvent.click(await screen.findByTestId('mail-folder-menu'));
    const entry = (await screen.findByText(`${M}.mark_folder_read`)).closest('button')!;
    expect(entry.disabled).toBe(seen);
  });

  it('marks the open folder as read', async () => {
    await openTheirs('work');
    await pickInHeader(`${M}.mark_folder_read`);
    await waitFor(() => expect(toasts()).toEqual([`success ${M}.toast_marked_read_count {"count":1}`]));
    expect(writes()).toEqual(['them own Email/set {"update":{"work1":{"keywords/$seen":true}}}']);
  });
});

describe('Mark all folders as read', () => {
  const unread = (login: 'me' | 'them') => {
    const folders = login === 'me' ? mail().mailboxes.filter(({ isShared }) => !isShared) : mail().accountMailboxes.them;
    return folders.reduce((sum, folder) => sum + folder.unreadEmails, 0);
  };
  const entry = `${M}.mark_all_folders_read`;
  const fromFolderList = async () => {
    fireEvent.contextMenu(screen.getByText('me'), { clientX: 20, clientY: 20 });
    fireEvent.click(await screen.findByText(entry));
  };
  const logins = () => [...new Set(writes().map((write) => write.slice(0, write.indexOf(' {'))))];

  it("in the list header's menu is for the login whose folder is open", async () => {
    await openTheirs('work');
    await pickInHeader(entry);
    await answer(entry);
    await waitFor(() => expect(toasts()).toEqual([`success ${M}.toast_marked_read_count {"count":3}`]));
    expect(logins()).toEqual(['them own Email/set']);
    expect([unread('them'), unread('me')]).toEqual([0, 6]);
    expect(mail()).toMatchObject({ viewingAccountId: 'them', selectedMailbox: 'work' });
    expect(mail().emails.map((email) => !!email.keywords.$seen)).toEqual([true]);
  });

  it('in the folder list is for the login the list belongs to', async () => {
    await openTheirs('work');
    await fromFolderList();
    await answer(entry);
    await waitFor(() => expect(toasts()).toEqual([`success ${M}.toast_marked_read_count {"count":6}`]));
    expect(logins()).toEqual(['me own Email/set']);
    expect([unread('them'), unread('me')]).toEqual([3, 0]);
    expect(mail()).toMatchObject({ viewingAccountId: null, selectedMailbox: 'inbox' });
  });

  it('counts for nothing after the login was switched there and back', async () => {
    await openTheirs('work');
    await pickInHeader(entry);
    await question();
    bumpStoreEpoch();
    await answer(entry);
    await settle();
    expect(writes()).toEqual([]);
  });

  it('marks nothing while the list of its login is not there', async () => {
    await openTheirs('work');
    act(() => { useEmailStore.setState({ mailboxes: [] }); });
    await fromFolderList();
    await waitFor(() => expect(toasts()).toEqual([`error ${M}.toast_error_mark_read`]));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(writes()).toEqual([]);
  });
});
