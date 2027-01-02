import React, { Suspense, lazy } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { ToastContainer } from '@/components/ui/toast';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';

// Exercise the real standard sidebar, confirmation, MailApp, store and JMAP
// deletion over deferred HTTP responses. Only external services and unrelated
// surfaces are mocked; both personal and delegated folders use the same UI.

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ onDelete }: { onDelete?: () => void }) => (
    <button onClick={() => onDelete?.()}>stub delete</button>
  ),
}));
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
vi.mock('@/components/email/email-list', async () => {
  const { AskPlace, listPlace } = await import('@/components/email/mail-ask');
  return { EmailList: () => <div><AskPlace at={listPlace(useEmailStore((s) => s.selectedMailbox))} />message list</div> };
});

vi.mock('@/hooks/use-mailbox-drop', () => ({ useMailboxDrop: () => ({ dropHandlers: {}, isValidDropTarget: false, isInvalidDropTarget: false }) }));
vi.mock('@/hooks/use-tag-drop', () => ({ useTagDrop: () => ({ dropHandlers: {}, isValidDropTarget: false }) }));
vi.mock('@/components/email/rules-menu', () => ({ FolderRulesSubMenu: () => null }));
import { usePolicyStore } from '@/stores/policy-store';
import { useUIStore } from '@/stores/ui-store';
import { useAccountStore } from '@/stores/account-store';
import { evictAll } from '@/lib/account-state-manager';
import { JMAPClient } from '@/lib/jmap/client';

const { MailApp } = await import('@/components/mail/mail-app');
function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}
function box(id: string, name: string, extra: Partial<Mailbox> = {}): Mailbox {
  return { id, name, sortOrder: 1, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
    myRights: { mayReadItems: true, mayRename: true, mayDelete: true, mayCreateChild: true,
      mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true, maySubmit: true },
    isSubscribed: true, isShared: false, ...extra };
}


const initialBoxes = () => [
  box('inbox', 'Inbox', { role: 'inbox', accountId: 'own' }),
  box('trash', 'Trash', { role: 'trash', accountId: 'own' }),
  box('owner:trash', 'Trash', { role: 'trash', originalId: 'trash', isShared: true, accountId: 'owner', accountName: 'Team' }),
  box('projects', 'Projects', { accountId: 'own' }),
  box('other', 'Other', { accountId: 'own' }),
  box('owner:projects', 'Shared projects', { originalId: 'projects', accountId: 'owner', accountName: 'Team', isShared: true }),
];
let reply: ReturnType<typeof deferred<Response>>;
let client: ReturnType<typeof fixtureClient>;
let network: ReturnType<typeof vi.fn<typeof fetch>>;
let deleted: ReturnType<typeof vi.fn<() => void>>;
const row = (id: string) => screen.queryAllByTestId('folder-row').find(el => el.getAttribute('data-mailbox-id') === id);
const toastTitles = () => useToastStore.getState().toasts.map(t => [t.type, t.title]);
const targetId = (shared: boolean) => shared ? 'owner:projects' : 'projects';
function fixtureClient() {
  const real = new JMAPClient('https://mail.example.test', 'a@example.test', 'synthetic');
  Object.assign(real, { apiUrl: 'https://mail.example.test/jmap', accountId: 'own' });
  return {
    getAccountId: () => 'own', getServerUrl: () => 'https://mail.example.test', getUsername: () => 'a@example.test',
    getCapabilities: () => ({}), getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    supportsSieve: () => false,
    getMailboxes: async (accountId = 'own') => useEmailStore.getState().mailboxes
      .filter(m => m.accountId === accountId).map(m => ({ ...m, id: m.originalId || m.id })),
    updateMailbox: vi.fn(real.updateMailbox.bind(real)),
    deleteMailbox: vi.fn(real.deleteMailbox.bind(real)),
    getAllMailboxes: vi.fn().mockResolvedValue(initialBoxes()),
  };
}
function ToastSurface() {
  const toasts = useToastStore(s => s.toasts);
  const remove = useToastStore(s => s.removeToast);
  return <ToastContainer toasts={toasts} onClose={remove} />;
}
async function renderMail(id: string) {
  useEmailStore.setState({ selectedMailbox: id });
  render(<><MailApp /><ToastSurface /></>);
  await waitFor(() => expect(row(id)).toBeTruthy());
}
async function openDelete(id: string) {
  fireEvent.contextMenu(row(id)!, { clientX: 20, clientY: 20 });
  const item = await screen.findByTestId('mailbox-delete');
  expect(item).not.toBeDisabled();
  fireEvent.click(item);
  await screen.findByRole('group', { name: /mailbox_context_menu.trash_tree/ });
  expect(screen.queryByRole('alertdialog')).toBeNull();
}
async function confirmDelete(id: string, previousRequests = 0) {
  await openDelete(id);
  expect(network).toHaveBeenCalledTimes(previousRequests);
  fireEvent.click(screen.getByRole('button', { name: 'mail_p2_folders.empty_folder_move' }));
  await waitFor(() => expect(screen.queryByRole('group', { name: /mailbox_context_menu.trash_tree/ })).toBeNull());
  await waitFor(() => expect(network).toHaveBeenCalledTimes(previousRequests + 1));
}
function response(method: string, result: Record<string, unknown>) {
  return new Response(JSON.stringify({ sessionState: 'session-1', methodResponses: [[method, result, '0']] }), {
    status: 200, headers: { 'content-type': 'application/json' },
  });
}
function expectRequest(shared: boolean, index = 0) {
  expect(network.mock.calls[index][0]).toBe('https://mail.example.test/jmap');
  expect(JSON.parse(network.mock.calls[index][1]!.body as string).methodCalls).toEqual([
    ['Mailbox/set', { accountId: shared ? 'owner' : 'own', update: { projects: { parentId: 'trash' } } }, '0'],
  ]);
  expect(client.updateMailbox).toHaveBeenLastCalledWith('projects', { parentId: 'trash' }, shared ? 'owner' : undefined);
}
function expectPending(id: string) {
  expect(useEmailStore.getState().mailboxes).toEqual(initialBoxes());
  expect(useEmailStore.getState().selectedMailbox).toBe(id);
  expect(row(id)!.querySelector('button')).toHaveAttribute('aria-current', 'page');
  expect(toastTitles()).toEqual([]);
  expect(deleted).not.toHaveBeenCalled();
}
async function resolveSuccess(shared: boolean) {
  await act(async () => { reply.resolve(response('Mailbox/set', {
    accountId: shared ? 'owner' : 'own', oldState: 's0', newState: 's1', updated: { projects: null },
  })); });
  const id = targetId(shared);
  expect(client.deleteMailbox).not.toHaveBeenCalled();
  expect(useEmailStore.getState().selectedMailbox).toBe('inbox');
  expect(deleted).toHaveBeenCalledExactlyOnceWith({ mailboxId: id, name: shared ? 'Shared projects' : 'Projects' });
  expect(toastTitles()).toContainEqual(['success', 'mail_list_extra.moved_to']);
}
beforeEach(() => {
  clearAllHooks(); evictAll();
  vi.spyOn(usePolicyStore.getState(), 'fetchPolicy').mockResolvedValue(undefined);
  localStorage.setItem('bulwark-demo-simulate', 'off');
  localStorage.setItem('sidebarSharedExpanded', 'true');
  localStorage.setItem('sidebarExpandedSharedAccounts', JSON.stringify(['shared-account-owner']));
  reply = deferred<Response>(); client = fixtureClient();
  network = vi.fn<typeof fetch>().mockImplementation((_url, init) => {
    expect(init?.method).toBe('POST');
    expect(_url).toBe('https://mail.example.test/jmap');
    return reply.promise;
  });
  vi.stubGlobal('fetch', network);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  deleted = vi.fn(); emailHooks.onMailboxDelete.register('delete-test', deleted);
  useAccountStore.setState({ accounts: [], activeAccountId: 'login' });
  useAuthStore.setState({ isAuthenticated: true, isLoading: false, client, activeAccountId: 'login', identities: [],
    getClientForAccount: (id: string) => id === 'login' ? client : undefined,
    getAllConnectedClients: () => new Map([['login', client]]),
  } as never);
  useSettingsStore.setState({ enableUnifiedMailbox: false, interfaceLayout: 'default', mailLayout: 'split', simpleMode: false, hideAccountSwitcher: true } as never);
  useUIStore.setState({ activeView: 'list', sidebarOpen: false, sidebarCollapsed: false, sidebarWidth: 256, compactSidebarExpanded: false, isMobile: false, isCompact: false, isDesktop: true });
  useEmailStore.setState({ mailboxes: initialBoxes(), selectedMailbox: 'projects', selectedEmail: null, emails: [],
    selectedKeyword: null, viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '', error: null,
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', selectedEmailKeys: new Set(),
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
  } as never);
});
afterEach(() => { clearAllHooks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([false, true])('method refusal preserves folder and selection and allows deliberate retry (shared=%s)', async shared => {
  const id = targetId(shared);
  await renderMail(id); await confirmDelete(id); expectPending(id); expectRequest(shared);
  await act(async () => { reply.resolve(response('error', { type: 'forbidden', description: 'Deletion refused by policy' })); });
  expect(useEmailStore.getState().mailboxes).toEqual(initialBoxes());
  expect(useEmailStore.getState().selectedMailbox).toBe(id);
  expect(row(id)!.querySelector('button')).toHaveAttribute('aria-current', 'page');
  expect(toastTitles()).toEqual([['error', 'settings.folders.move_error']]);
  expect(screen.getByText('settings.folders.move_error')).toBeVisible();
  expect(deleted).not.toHaveBeenCalled();
  expect(network).toHaveBeenCalledTimes(1);

  reply = deferred<Response>();
  await confirmDelete(id, 1); expectRequest(shared, 1);
  expect(useEmailStore.getState().mailboxes).toEqual(initialBoxes());
  expect(deleted).not.toHaveBeenCalled();
  await resolveSuccess(shared);
  expect(network).toHaveBeenCalledTimes(2);
  expect(toastTitles()).toEqual([
    ['error', 'settings.folders.move_error'],
    ['success', 'mail_list_extra.moved_to'],
  ]);
});
const withFolders = (change: (boxes: Mailbox[]) => Mailbox[]) => useEmailStore.setState({ mailboxes: change(initialBoxes()) } as never);

it('moves a parent with mail and subfolders from the keyboard with a single update', async () => {
  withFolders(boxes => [...boxes, box('sub', 'Sub', { accountId: 'own', parentId: 'projects', totalEmails: 12 })]);
  await renderMail('inbox');
  const button = row('projects')!.querySelector('button')!;
  button.focus();
  fireEvent.keyDown(button, { key: 'Delete' });
  await screen.findByRole('group', { name: /mailbox_context_menu.trash_tree/ });
  fireEvent.click(screen.getByRole('button', { name: 'mail_p2_folders.empty_folder_move' }));
  await waitFor(() => expectRequest(false));
  expect(client.deleteMailbox).not.toHaveBeenCalled();
});

it('empties a folder from its menu by opening it and asking above its list', async () => {
  withFolders((boxes) => boxes.map((mb) => (mb.id === 'other' ? { ...mb, totalEmails: 4 } : mb)));
  const emptyMailbox = vi.fn().mockResolvedValue(true);
  useEmailStore.setState({ emptyMailbox } as never);
  await renderMail('inbox');
  fireEvent.contextMenu(row('other')!, { clientX: 20, clientY: 20 });
  fireEvent.click(await screen.findByTestId('mailbox-empty-folder'));
  const question = await screen.findByRole('group', { name: 'mail_p2_folders.empty_folder_confirm_trash' });
  expect(useEmailStore.getState().selectedMailbox).toBe('other');
  expect(question.closest('nav')).toBeNull();
  expect(screen.queryByRole('alertdialog')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'mail_p2_folders.empty_folder_move' }));
  await waitFor(() => expect(emptyMailbox).toHaveBeenCalledExactlyOnceWith(client, 'other', expect.objectContaining({ login: null, count: 4 })));
});

it('leaves another login when emptying an active-login folder with the same id from the folder list', async () => {
  withFolders((boxes) => boxes.map((mb) => (mb.id === 'other' ? { ...mb, totalEmails: 4 } : mb)));
  const moveMailboxContents = vi.fn().mockResolvedValue(4);
  Object.assign(client, { moveMailboxContents });
  useEmailStore.setState({
    emptyMailbox: useEmailStore.getInitialState().emptyMailbox,
    viewingAccountId: 'other-login',
    accountMailboxes: { 'other-login': [box('other', 'Other', { totalEmails: 9 })] },
  } as never);
  await renderMail('other');
  fireEvent.contextMenu(row('other')!, { clientX: 20, clientY: 20 });
  fireEvent.click(await screen.findByTestId('mailbox-empty-folder'));
  await screen.findByRole('group', { name: 'mail_p2_folders.empty_folder_confirm_trash' });
  expect(useEmailStore.getState().viewingAccountId).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'mail_p2_folders.empty_folder_move' }));
  await waitFor(() => expect(moveMailboxContents).toHaveBeenCalledExactlyOnceWith('other', 'trash', undefined, false));
});

it('hides Empty Spam in the All Spam merged view', async () => {
  useEmailStore.setState({ isUnifiedView: true, unifiedRole: 'junk', selectedMailbox: 'unified:junk' } as never);
  render(<><MailApp /><ToastSurface /></>);
  await waitFor(() => expect(screen.getByTestId('mail-folder-menu')).toBeTruthy());
  fireEvent.click(screen.getByTestId('mail-folder-menu'));
  await screen.findByRole('menuitem', { name: 'refresh' });
  expect(screen.queryByTestId('mail-empty-folder')).toBeNull();
});
it('names a new subfolder in its unfolded parent', async () => {
  const createMailbox = vi.fn().mockResolvedValue(true);
  useEmailStore.setState({ createMailbox } as never);
  withFolders((boxes) => [...boxes, box('sub', 'Sub', { accountId: 'own', parentId: 'projects' })]);
  localStorage.setItem('expandedMailboxes', '[]');
  await renderMail('inbox');
  expect(row('sub')).toBeUndefined();
  fireEvent.contextMenu(row('projects')!, { clientX: 20, clientY: 20 });
  fireEvent.click(await screen.findByTestId('mailbox-new-subfolder'));
  const field = await screen.findByRole('textbox', { name: 'mailbox_context_menu.name_in' });
  expect(row('sub')).toBeTruthy();
  fireEvent.change(field, { target: { value: 'Invoices' } });
  fireEvent.keyDown(field, { key: 'Enter' });
  await waitFor(() => expect(createMailbox).toHaveBeenCalledExactlyOnceWith(client, 'Invoices', 'projects', undefined, { ofActiveLogin: true }));
  await waitFor(() => expect(screen.queryByRole('textbox', { name: 'mailbox_context_menu.name_in' })).toBeNull());
});
