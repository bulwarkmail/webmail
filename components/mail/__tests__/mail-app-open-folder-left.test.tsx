import React, { Suspense, lazy, useInsertionEffect } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllStores } from '@/lib/account-state-manager';
import { useRegisteredCommandGroups } from '@/lib/command-registry';
import { openMailLink, resetMailLinks } from '@/lib/desktop/mail-links';
import { forgetEmailPrefetches } from '@/lib/email-prefetch';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { CROSS_VIEW_IDS, UNIFIED_MAILBOX_IDS, type Email, type Mailbox } from '@/lib/jmap/types';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { hasOldRows, invalidateUnifiedMailboxes, resolveEmailBlobContext, useEmailStore } from '@/stores/email-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { useUIStore } from '@/stores/ui-store';

// A message takes a while to arrive, and the folder on screen changes, or is
// only read again, before it does.

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
const device = vi.hoisted(() => ({ phone: false }));
const seen = vi.hoisted(() => ({ conversation: null as Record<string, unknown> | null, list: null as Record<string, unknown> | null, sidebar: null as Record<string, unknown> | null, reader: null as Record<string, unknown> | null, history: null as Record<string, unknown> | null }));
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
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: device.phone, isTablet: false, isDesktop: !device.phone }),
  useMediaQuery: () => false,
  useIsDesktop: () => !device.phone,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));

const { MailApp } = await import('../mail-app');
const { useMoveDialogStore } = await import('@/components/email/move-to-dialog');

const mailbox = (id: string, role: string, account = 'own') => ({
  id: account === 'own' ? id : `${account}:${id}`, originalId: id, name: role, role, accountId: account, isShared: account !== 'own',
  sortOrder: 0, totalEmails: 2, unreadEmails: 0, totalThreads: 2, unreadThreads: 0, isSubscribed: true,
}) as Mailbox;
const folders = [mailbox('a', 'inbox'), mailbox('b', 'trash'), mailbox('a', 'inbox', 'team'), mailbox('b', 'trash', 'team')];
const message = (id: string, account = 'own', extra: Partial<Email> = {}) => ({
  id, threadId: `t-${id}`, subject: `${account} ${id}`, receivedAt: '2026-11-11T10:00:00Z', keywords: {}, mailboxIds: { a: true },
  from: [{ email: 'sam@example.org' }], to: [{ email: 'me@example.org' }], size: 10, ...extra,
}) as unknown as Email;
const withBody = (email: Email) => ({
  ...email, bodyValues: { 1: { value: email.subject } }, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }],
}) as unknown as Email;

type Method = ReturnType<typeof vi.fn>;
let client: Record<'advancedSearchEmails' | 'getAllMailboxes' | 'getAllMailboxesWithState' | 'getEmail' | 'getEmailChanges' | 'getEmails' | 'getThread' | 'getThreadEmails' | 'hasDelayedSend' | 'markAsRead' | 'moveEmail' | 'moveToTrash' | 'toggleStar', Method> & IJMAPClient;
/** A login's client: `given`, and a mock that resolves to nothing for every other method. */
const makeClient = (given: Record<string, (...args: never[]) => unknown>) => {
  const methods = new Map<string, Method>(Object.entries(given).map(([name, run]) => [name, vi.fn(run)]));
  return new Proxy({}, { get: (_target, name: string) => {
    if (name === 'then') return undefined;
    if (!methods.has(name)) methods.set(name, vi.fn(async () => undefined));
    return methods.get(name);
  } }) as typeof client;
};
type Answer = (answer?: Email | Error | null) => void;
/** Answers the message asked for last: at once, or `arrive` with what follows from it. */
let answer: Answer;
const arrive = async (...given: Parameters<Answer>) => { await act(async () => { answer(...given); }); await wait(); };
const wait = (ms = 60) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const open = () => useEmailStore.getState().selectedEmail?.subject ?? null;
const row = (id: string) => useEmailStore.getState().emails.find((email) => email.id === id)!;
const click = async (id: string) => { await act(async () => { void (seen.list?.onEmailSelect as (email: Email) => unknown)(row(id)); }); };
const openFolder = async (id: string) => { await act(async () => { void (seen.sidebar?.onMailboxSelect as (id: string) => unknown)(id); }); await wait(); };
const show = async (page = <MailApp />) => { render(page); await screen.findByText('message list', {}, { timeout: 8000 }); await wait(); };

beforeEach(() => {
  device.phone = false;
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  clearAllHooks();
  resetMailLinks();
  useAccountStore.setState({ accounts: [] });
  useToastStore.setState({ toasts: [] });
  forgetEmailPrefetches();
  forgetFolderLists();
  const none = () => null;
  client = makeClient({
    getAccountId: () => 'own', getUsername: () => 'me@example.org', getServerUrl: () => 'https://mail.example', getSieveAccountId: none, getSession: none,
    getSharedAccounts: () => [], hasDelayedSend: () => false, hasCapability: () => false, keepsServerTextOrder: () => false, isOfflineOnly: () => false, hiddenMailboxIds: () => [],
    getAccountCapability: () => undefined, onConnectionChange: () => undefined, onStateChange: () => undefined, getMaxDelayedSend: () => 0,
    getMailboxes: async () => folders, getThread: async () => null, getThreads: async () => [], getThreadEmails: async () => [], getSomeEmails: async () => [],
    getEmails: async (_folder: string, account?: string) => ({ emails: ['m1', 'm2'].map((id) => message(id, account)), hasMore: false, total: 2 }),
    getEmail: (id: string, account?: string) => new Promise<Email>((resolve, reject) => {
      answer = (given = withBody(message(id, account))) => { if (given instanceof Error) reject(given); else resolve(given as Email); };
    }),
  });
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client, activeAccountId: 'me', identities: [],
    getClientForAccount: ((id: string) => (id === 'me' ? client : undefined)) as never,
    getAllConnectedClients: (() => new Map([['me', client]])) as never,
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, mailLayout: 'split', deleteAction: 'trash', confirmDelete: false, returnToListAfterAction: false, markAsReadDelay: 0 } as never);
  useEmailStore.setState({
    ...useEmailStore.getInitialState(), emails: ['m1', 'm2'].map((id) => message(id)), selectedMailbox: 'a', mailboxes: folders,
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchQuota: vi.fn().mockResolvedValue(undefined),
    fetchTagCounts: vi.fn().mockResolvedValue(undefined), refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
  } as never, true);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const stamps = { sourceClientAccountId: 'me', sourceAccountId: 'own' };
const openInTeam = async () => { await show(); await openFolder('team:a'); };
const followLink = async (link: { id: string; accountId?: string; ownerAccountId?: string; kind?: 'message' | 'thread' }) => {
  await act(async () => { openMailLink({ kind: 'message', ...link }, undefined, () => {}); });
  await wait();
};
const remove = async (action = seen.reader?.onDelete) => { await act(async () => { void (action as () => unknown)(); }); await wait(); };
/** Next writes the address of a move within the app while the page it leads to is drawn. */
const AddressBar = ({ path }: { path: string }) => { useInsertionEffect(() => { window.history.pushState(null, '', path); }, [path]); return null; };
/** The list of a folder takes until `lists()`. */
const slowLists = () => {
  const waiting: Array<() => void> = [];
  const answerNow = client.getEmails.getMockImplementation() as (...args: unknown[]) => unknown;
  client.getEmails.mockImplementation(async (...args: unknown[]) => { await new Promise<void>((resolve) => { waiting.push(resolve); }); return answerNow(...args); });
  return async () => { await act(async () => { waiting.splice(0).forEach((go) => go()); }); await wait(); };
};

describe('a message on its way when another folder is opened', () => {
  it('stays closed, and the reader waits for nothing', async () => {
    await show();
    await click('m1');
    await openFolder('team:a');
    expect(useEmailStore.getState().isLoadingEmail).toBe(false);
    await arrive();
    expect(open()).toBeNull();
    expect(client.markAsRead).not.toHaveBeenCalled();
    await act(async () => { (seen.reader?.onDelete as (() => void) | undefined)?.(); });
    await wait();
    expect(client.moveToTrash).not.toHaveBeenCalled();
  });

  it('does not bring back the one read before it when it cannot be loaded', async () => {
    await show();
    await click('m1');
    await arrive();
    expect(open()).toBe('own m1');
    await click('m2');
    await openFolder('team:a');
    await arrive(new Error('timeout'));
    expect(open()).toBeNull();
  });

  it('leaves the message opened there alone', async () => {
    await show();
    await click('m1');
    const late = answer;
    await openFolder('team:a');
    await click('m2');
    await arrive();
    await act(async () => { late(); });
    await wait();
    expect(open()).toBe('team m2');
  });

  it('stays closed when Back was on its way to it', async () => {
    await openInTeam();
    await act(async () => { void (seen.history?.onRestore as (entry: unknown) => unknown)({ mailboxId: 'a', emailId: 'm9', emailKey: 'm9', threadId: null, composerOpen: false, sidebarOpen: false, login: 'me' }); });
    await wait();
    expect(useEmailStore.getState().selectedMailbox).toBe('a');
    await openFolder('team:a');
    await arrive();
    expect(open()).toBeNull();
  });

  describe('as the next one after a delete', () => {
    const deleteFirst = async () => {
      await show();
      await click('m1');
      await arrive();
      await act(async () => { (seen.reader?.onDelete as () => void)(); });
      await wait();
      await openFolder('team:a');
    };

    it('leaves the reader to the message the folder opened shows', async () => {
      await deleteFirst();
      const late = answer;
      await act(async () => {
        useEmailStore.getState().selectEmail(row('m2'));
        late();
        await Promise.resolve();
      });
      await wait();
      expect(open()).not.toBe('own m2');
      await arrive();
      expect(useEmailStore.getState().selectedEmail).toMatchObject({ subject: 'team m2', bodyValues: { 1: { value: 'team m2' } } });
    });

    it('leaves the one opening there loading', async () => {
      await deleteFirst();
      const late = answer;
      await act(async () => {
        useEmailStore.getState().setLoadingEmail(true);
        late();
      });
      await wait();
      expect(useEmailStore.getState().isLoadingEmail).toBe(true);
    });

    it('leaves the reader to one picked meanwhile, or closed', async () => {
      await show();
      await click('m1');
      await arrive();
      await act(async () => { (seen.reader?.onDelete as () => void)(); });
      await wait();
      expect(open()).toBe('own m2');
      const late = answer;
      await act(async () => { useEmailStore.getState().selectEmail(withBody(message('m3'))); });
      await act(async () => { late(); });
      await wait();
      expect(open()).toBe('own m3');
      expect(useEmailStore.getState().isLoadingEmail).toBe(false);
    });
  });

  it('leaves the message open in the login switched to', async () => {
    useEmailStore.setState({ emails: [message('m1', 'own', stamps)] });
    await show();
    await click('m1');
    await act(async () => {
      clearAllStores();
      useAuthStore.setState({ activeAccountId: 'other', getClientForAccount: (() => client) as never });
      useEmailStore.setState({ mailboxes: folders, selectedMailbox: 'a', emails: [message('m3')], selectedEmail: withBody(message('m3')) });
    });
    expect(useEmailStore.getState().isLoadingEmail).toBe(false);
    await arrive();
    expect(open()).toBe('own m3');
  });

  it('stays closed when the scheduled messages of another account are opened', async () => {
    client.hasDelayedSend.mockReturnValue(true);
    await show();
    await act(async () => { useEmailStore.getState().setScheduledView(true); });
    await click('m1');
    await act(async () => { useEmailStore.getState().setScheduledView(true, 'team'); });
    await arrive();
    expect(useEmailStore.getState().scheduledAccountScope).toBe('team');
    expect(open()).toBeNull();
  });

  it('leaves the reader when its folder is gone, with nothing left loading', async () => {
    await show();
    await click('m1');
    await act(async () => { useEmailStore.setState({ selectedMailbox: 'b' }); });
    await arrive();
    expect(open()).toBeNull();
    expect(useEmailStore.getState().isLoadingEmail).toBe(false);
  });
});

describe('a message on its way while its folder stays open', () => {
  it('opens, is marked read and can be deleted', async () => {
    await show();
    await click('m1');
    await arrive();
    expect(open()).toBe('own m1');
    expect(client.markAsRead).toHaveBeenCalledWith('m1', true, undefined);
    await act(async () => { (seen.reader?.onDelete as () => void)(); });
    await wait();
    expect(client.moveToTrash).toHaveBeenCalledWith('m1', 'b', undefined, false);
  });

  it('opens when the list is read again or searched meanwhile', async () => {
    await show();
    await click('m1');
    await act(async () => {
      await useEmailStore.getState().fetchEmails(client, 'a');
      await useEmailStore.getState().refreshCurrentMailbox(client);
      useEmailStore.getState().setSearchQuery('report');
      useEmailStore.getState().setSearchQuery('');
    });
    await arrive();
    expect(open()).toBe('own m1');
  });

  it('opens in a tag when the folder behind the tag changes meanwhile', async () => {
    await show();
    await act(async () => {
      useEmailStore.getState().selectKeyword('work');
      useEmailStore.setState({ emails: [message('m1', 'own', stamps)] });
    });
    await click('m1');
    await act(async () => { useEmailStore.setState({ selectedMailbox: 'b' }); });
    await arrive();
    expect(open()).toBe('own m1');
  });

  it('opens in a folder of another login when the folders of the active one are read meanwhile', async () => {
    client.getAllMailboxesWithState.mockResolvedValue({ mailboxes: folders, states: {} });
    useAuthStore.setState({ getClientForAccount: (() => client) as never });
    useEmailStore.setState({ viewingAccountId: 'other', accountMailboxes: { other: [mailbox('work', '')] }, selectedMailbox: 'work' });
    await show();
    await click('m1');
    await act(async () => { await useEmailStore.getInitialState().fetchMailboxes(client); });
    await arrive();
    expect(useEmailStore.getState().selectedMailbox).toBe('work');
    expect(open()).toBe('own m1');
  });

  it('opens when a merged view is read again meanwhile', async () => {
    await show();
    await act(async () => {
      useEmailStore.setState({ selectedMailbox: UNIFIED_MAILBOX_IDS.inbox, isUnifiedView: true, unifiedRole: 'inbox', emails: [message('m1', 'own', stamps)] });
    });
    await click('m1');
    await act(async () => { await useEmailStore.getState().fetchUnifiedEmails([], 'inbox'); });
    await arrive();
    expect(open()).toBe('own m1');
  });

  it('opens from a link, with its folder', async () => {
    await show();
    await followLink({ id: 'm1', ownerAccountId: 'team' });
    await arrive();
    expect(useEmailStore.getState().selectedMailbox).toBe('team:a');
    expect(open()).toBe('team m1');
  });
});

describe('a message a link names', () => {
  it.each([
    ['message', 'the shared account', 'a', { id: 'm1', ownerAccountId: 'team' }, 'team:a', 'team m1', 'team'],
    ['message', 'the own account', 'team:a', { id: 'm1' }, 'a', 'own m1', undefined],
    ['conversation', 'the shared account', 'a', { kind: 'thread' as const, id: 't-m1', ownerAccountId: 'team' }, 'team:a', 'team m1', 'team'],
  ])('opens with its folder, before the list is there: a %s of %s', async (_what, _whose, from, link, folder, subject, account) => {
    client.getThreadEmails.mockImplementation((async (_id: string, owner?: string) => [message('m1', owner ?? 'own')]) as never);
    await show();
    if (from !== 'a') await openFolder(from);
    const lists = slowLists();
    await followLink(link);
    await arrive();
    expect([open(), useEmailStore.getState().selectedMailbox]).toEqual([subject, folder]);
    await remove();
    expect(client.moveToTrash.mock.calls).toEqual([['m1', 'b', account, false]]);
    expect(open()).toBeNull();
    await lists();
    expect(useEmailStore.getState().emails.map((email) => email.subject)).toEqual([subject, subject.replace('m1', 'm2')]);
  });

  it.each([['message', { id: 'm1', ownerAccountId: 'team' }], ['conversation', { kind: 'thread' as const, id: 't-m1', ownerAccountId: 'team' }]])('is read, starred and archived as itself before the list is there: a %s', async (_what, link) => {
    client.getThreadEmails.mockImplementation((async (_id: string, owner?: string) => [message('m1', owner ?? 'own')]) as never);
    useEmailStore.setState({
      mailboxes: [...folders, mailbox('c', 'archive'), mailbox('c', 'archive', 'team')],
      emails: [message('m1', 'own', { threadId: 't-own', keywords: { $seen: true, $flagged: true } }), message('m2', 'own', { threadId: 't-own' })],
    });
    await show();
    const lists = slowLists();
    await followLink(link);
    await arrive();
    await act(async () => { (seen.reader?.onToggleStar as () => void)(); (seen.reader?.onArchive as () => void)(); });
    await wait();
    expect(client.markAsRead.mock.calls).toEqual([['m1', true, 'team']]);
    expect(client.toggleStar.mock.calls).toEqual([['m1', true, 'team']]);
    expect(client.moveEmail.mock.calls).toEqual([['m1', 'c', 'team']]);
    await lists();
  });

  it('is not left as the only row when its list fails, and the list is there with the next try', async () => {
    await show();
    client.getEmails.mockRejectedValueOnce(new Error('timeout'));
    await followLink({ id: 'm1', ownerAccountId: 'team' });
    await arrive();
    expect([open(), useEmailStore.getState().emails, useEmailStore.getState().error]).toEqual(['team m1', [], 'timeout']);
    await openFolder('team:a');
    expect(useEmailStore.getState().emails.map((email) => email.subject)).toEqual(['team m1', 'team m2']);
  });

  it.each([['before', 0], ['after', 1]])('leaves the list of its folder whole when new mail comes %s it', async (_when, listFirst) => {
    await show();
    const lists = slowLists();
    await followLink({ id: 'm1', ownerAccountId: 'team' });
    await arrive();
    client.getEmails.mockResolvedValue({ emails: ['new', 'm1', 'm2'].map((id) => message(id, 'team')), hasMore: false, total: 3 });
    let refresh: Promise<void> | undefined;
    await act(async () => { refresh = useEmailStore.getState().refreshCurrentMailbox(client); if (!listFirst) await refresh; });
    await lists();
    await act(async () => { await refresh; });
    const subjects = () => useEmailStore.getState().emails.map((email) => email.subject);
    expect(subjects()).toEqual(expect.arrayContaining(['team m1', 'team m2']));
    await openFolder('b');
    await openFolder('team:a');
    expect(subjects()).toEqual(['team new', 'team m1', 'team m2']);
  });

  it('leaves the list of its folder whole when a search over it had not answered yet', async () => {
    client.getEmails.mockImplementation(async (_folder: string, account?: string) => ({ emails: ['m1', 'm2'].map((id) => message(id, account)), hasMore: false, total: 2, state: 's1' }));
    client.getEmailChanges.mockResolvedValue({ created: [], updated: [], destroyed: [], newState: 's1', hasMoreChanges: false });
    await openInTeam();
    await openFolder('a');
    await act(async () => { useEmailStore.setState({ searchQuery: 'report' }); });
    await followLink({ id: 'm1' });
    await arrive();
    expect([open(), ...useEmailStore.getState().emails.map((email) => email.subject)]).toEqual(['own m1', 'own m1', 'own m2']);
  });

  it('is the one of the account in the address, also when the app goes there itself', async () => {
    window.history.replaceState(null, '', '/apps/notes');
    await show(<><MailApp linkSegments={['message', 'm1']} /><AddressBar path="/mail/message/m1?owner=team" /></>);
    await arrive();
    window.history.replaceState(null, '', '/');
    expect([open(), useEmailStore.getState().selectedMailbox]).toEqual(['team m1', 'team:a']);
  });

  /** The shared account's folders are not in the list, and come with the next one it is asked for. */
  const withoutTeam = (next = folders.slice(0, 2)) => useEmailStore.setState({
    mailboxes: folders.slice(0, 2), fetchMailboxes: vi.fn(async () => { useEmailStore.setState({ mailboxes: next }); }),
  });
  const toasts = () => useToastStore.getState().toasts.map((toast) => toast.title);

  it.each([
    ['message', { id: 'm1', ownerAccountId: 'team' }, 'deep_link.message_not_found'],
    ['conversation', { kind: 'thread' as const, id: 't-m1', ownerAccountId: 'team' }, 'deep_link.thread_not_found'],
  ])('stays closed, and the app says so, while no folder of its account is listed: a %s', async (_what, link, said) => {
    client.getThreadEmails.mockImplementation((async (_id: string, owner?: string) => [message('m1', owner ?? 'own')]) as never);
    withoutTeam();
    await show();
    await followLink(link);
    await arrive();
    expect([open(), useEmailStore.getState().selectedMailbox, useEmailStore.getState().isLoadingEmail]).toEqual([null, 'a', false]);
    expect(toasts()).toEqual([said]);
  });

  it('opens once its folder is in the list', async () => {
    withoutTeam(folders);
    await show();
    await followLink({ id: 'm1', ownerAccountId: 'team' });
    await arrive();
    expect([open(), useEmailStore.getState().selectedMailbox, toasts()]).toEqual(['team m1', 'team:a', []]);
  });

  it('stays closed when another folder was opened while the folder list was on its way', async () => {
    withoutTeam();
    let came = () => {};
    useEmailStore.setState({ fetchMailboxes: vi.fn(() => new Promise<void>((resolve) => { came = () => { useEmailStore.setState({ mailboxes: folders }); resolve(); }; })) });
    await show();
    await followLink({ id: 'm1', ownerAccountId: 'team' });
    await arrive();
    await openFolder('b');
    await act(async () => { came(); });
    await wait();
    expect([open(), useEmailStore.getState().selectedMailbox, toasts()]).toEqual([null, 'b', []]);
  });

  it('opens beside the Inbox when the folder it is in is not listed, and Delete moves it to the Trash', async () => {
    await show();
    await openFolder('b');
    await followLink({ id: 'm1' });
    await arrive({ ...withBody(message('m1')), mailboxIds: { hidden: true } });
    expect([open(), useEmailStore.getState().selectedMailbox]).toEqual(['own m1', 'a']);
    await remove();
    expect(client.moveToTrash.mock.calls).toEqual([['m1', 'b', undefined, false]]);
  });

  it.each([
    ['a search over all folders', { searchQuery: 'report', searchMailboxId: '' }],
    ['a tag', { selectedKeyword: 'work', selectedKeywordAccountId: 'team' }],
  ])('ends %s that is open over its folder, and is a message of the folder', async (_what, view) => {
    await openInTeam();
    await act(async () => { useEmailStore.setState({ ...view, emails: [message('m1', 'team', { ...stamps, sourceAccountId: 'team' })] }); });
    await followLink({ id: 'm1', ownerAccountId: 'team' });
    await arrive();
    expect(useEmailStore.getState()).toMatchObject({ selectedMailbox: 'team:a', searchQuery: '', selectedKeyword: null, selectedEmail: { subject: 'team m1' } });
    expect(resolveEmailBlobContext(useEmailStore.getState().selectedEmail, client).accountId).toBe('team');
    await act(async () => { (seen.reader?.onToggleStar as () => void)(); });
    expect(client.toggleStar.mock.calls).toEqual([['m1', true, 'team']]);
    expect(seen.reader?.onNavigateNext).toBeDefined();
  });

  it('waits for the folders of the login it switches to', async () => {
    useAccountStore.setState({ accounts: ['me', 'other'].map((id, cookieSlot) => ({ id, cookieSlot, isConnected: true })) as never });
    useAuthStore.setState({ switchAccount: (async () => {
      clearAllStores();
      useAuthStore.setState({ activeAccountId: 'other', getClientForAccount: (() => client) as never });
    }) as never });
    await show();
    await followLink({ id: 'm1', accountId: 'other' });
    await arrive();
    expect(open()).toBeNull();
    await act(async () => { useEmailStore.setState({ mailboxes: [...folders], selectedMailbox: 'a' }); });
    await wait();
    expect([open(), useEmailStore.getState().selectedEmail?.sourceAccountId]).toEqual(['own m1', undefined]);
  });

  it('opens beside its folder from a tag, the scheduled messages and a folder of another login', async () => {
    client.hasDelayedSend.mockReturnValue(true);
    await show();
    for (const view of [{ selectedKeyword: 'work' }, { isScheduledView: true, selectedMailbox: '__scheduled__' }, { viewingAccountId: 'other', selectedMailbox: 'team:a' }]) {
      await act(async () => { useEmailStore.setState({ ...view, emails: [] }); });
      await followLink({ id: 'm1', ownerAccountId: 'team' });
      await arrive();
      expect(useEmailStore.getState()).toMatchObject({ selectedMailbox: 'team:a', selectedKeyword: null, isScheduledView: false, viewingAccountId: null });
      expect([open(), useEmailStore.getState().emails[0]?.subject]).toEqual(['team m1', 'team m1']);
    }
  });

  it.each([['message', { id: 'm1', ownerAccountId: 'team' }], ['conversation', { kind: 'thread' as const, id: 't-m1', ownerAccountId: 'team' }]])('stays closed once another folder was opened: a %s', async (_what, link) => {
    client.getThreadEmails.mockImplementation((async (_id: string, owner?: string) => [message('m1', owner ?? 'own')]) as never);
    await show();
    await followLink(link);
    await openFolder('b');
    await act(async () => { useEmailStore.getState().setLoadingEmail(true); });
    await arrive();
    expect([open(), useEmailStore.getState().selectedMailbox]).toEqual([null, 'b']);
    expect(useEmailStore.getState().isLoadingEmail).toBe(true);
  });

  it('opens also when the folder open before goes away meanwhile', async () => {
    client.getAllMailboxesWithState.mockResolvedValue({ mailboxes: folders.slice(0, 3), states: {} });
    const { fetchMailboxes } = useEmailStore.getInitialState();
    await show();
    await openFolder('team:b');
    await followLink({ id: 'm1', ownerAccountId: 'team' });
    await act(async () => { await fetchMailboxes(client); });
    expect(useEmailStore.getState().selectedMailbox).toBe('a');
    await arrive();
    expect([open(), useEmailStore.getState().selectedMailbox]).toEqual(['team m1', 'team:a']);
  });

  it('leaves the reader to a message clicked after it', async () => {
    await show();
    await followLink({ id: 'm1', ownerAccountId: 'team' });
    const late = answer;
    await click('m2');
    await arrive();
    await act(async () => { late(); });
    await wait();
    expect([open(), useEmailStore.getState().selectedMailbox]).toEqual(['own m2', 'a']);
  });
});

describe('Back and Forward', () => {
  const back = async (entry: Record<string, unknown>) => {
    await act(async () => { void (seen.history?.onRestore as (entry: unknown) => unknown)({ threadId: null, composerOpen: false, sidebarOpen: false, login: 'me', ...entry }); });
    await wait();
  };
  const toList = () => back({ mailboxId: 'a', emailId: null, emailKey: null });
  const toM9 = () => back({ mailboxId: 'a', emailId: 'm9', emailKey: 'm9' });

  it.each([
    ['a jump after the one to it', toM9, toList, null],
    ['a jump after the click on it', () => click('m1'), toList, null],
    ['a click after the jump to it', toM9, () => click('m2'), 'own m2'],
  ])('leave a message on its way closed: %s', async (_what, first, then, shown) => {
    await show();
    await first();
    const late = answer;
    await then();
    if (shown) await arrive();
    await act(async () => { late(); });
    await wait();
    expect([open(), useEmailStore.getState().isLoadingEmail]).toEqual([shown, false]);
  });

  it.each([
    ['the unified inbox', UNIFIED_MAILBOX_IDS.inbox, { unifiedRole: 'inbox', crossView: null }, ['own m1', 'own m2', 'team m1', 'team m2']],
    ['the unread mail of every folder', CROSS_VIEW_IDS.unread, { unifiedRole: null, crossView: 'unread' }, ['own m1', 'team m1']],
  ])('bring back %s with its list and message', async (_what, mailboxId, view, listed) => {
    useAccountStore.setState({ accounts: [{ id: 'me', isConnected: true }] as never });
    useSettingsStore.setState({ includeGroupInUnified: true });
    client.getAllMailboxes.mockResolvedValue(folders);
    client.advancedSearchEmails.mockImplementation(async (_filter: unknown, account: string) => ({ emails: [message('m1', account)], hasMore: false, total: 1 }));
    await show();
    await openFolder('b');
    await back({ mailboxId, emailId: 'm1', emailKey: 'me/team:m1' });
    await arrive();
    expect(useEmailStore.getState()).toMatchObject({ isUnifiedView: true, ...view, selectedEmail: { subject: 'team m1', sourceAccountId: 'team' } });
    expect(useEmailStore.getState().emails.map((email) => email.subject).sort()).toEqual(listed);
  });

  it('bring back an empty merged view, not the rows of the folder before', async () => {
    await show();
    await openFolder('b');
    await back({ mailboxId: UNIFIED_MAILBOX_IDS.inbox, emailId: null, emailKey: null });
    expect([useEmailStore.getState().emails, useEmailStore.getState().isLoading]).toEqual([[], false]);
  });

  it('leave the scheduled messages behind when a folder is opened', async () => {
    client.hasDelayedSend.mockReturnValue(true);
    let came = () => {};
    useEmailStore.setState({ fetchScheduledEmails: vi.fn(() => new Promise<void>((resolve) => { came = () => { useEmailStore.setState({ scheduledEmails: [message('m1')] as never }); resolve(); }; })) });
    await show();
    await back({ mailboxId: '__scheduled__', emailId: 'm1', emailKey: 'm1' });
    await openFolder('team:a');
    await act(async () => { came(); });
    await wait();
    expect([open(), useEmailStore.getState().selectedMailbox]).toEqual([null, 'team:a']);
  });

  it.each([['with its list', false], ['without its list', true]])('show the message of another account\'s folder, %s', async (_how, fails) => {
    await show();
    if (fails) client.getEmails.mockRejectedValue(new Error('timeout'));
    await back({ mailboxId: 'team:a', emailId: 'm1', emailKey: 'm1' });
    expect(open()).not.toBe('own m1');
    await arrive();
    expect([open(), useEmailStore.getState().selectedMailbox]).toEqual(['team m1', 'team:a']);
  });
});

describe('the next message after a delete', () => {
  const deleteFirst = async () => { await show(); await click('m1'); await arrive(); await remove(); };

  it('stays loading when it was asked for again and the first answer fails', async () => {
    await deleteFirst();
    const first = answer;
    await openFolder('team:a');
    await openFolder('a');
    await act(async () => { useEmailStore.getState().selectEmail(row('m2')); });
    await act(async () => { first(new Error('timeout')); });
    await wait();
    expect([open(), useEmailStore.getState().isLoadingEmail]).toEqual(['own m2', true]);
    await arrive();
    expect(useEmailStore.getState()).toMatchObject({ isLoadingEmail: false, selectedEmail: { bodyValues: { 1: { value: 'own m2' } } } });
  });

  it('is loaded in the login switched to, also with the id of the one shown before', async () => {
    await show();
    await click('m1');
    await arrive();
    const other = makeClient({ ...Object.fromEntries(['getAccountId', 'getUsername', 'getServerUrl', 'getSession', 'getSharedAccounts', 'hasDelayedSend', 'hasCapability', 'getMailboxes', 'getEmails', 'getEmail', 'getThread', 'getThreadEmails', 'keepsServerTextOrder', 'isOfflineOnly'].map((name) => [name, (...args: never[]) => (client as never as Record<string, (...args: never[]) => unknown>)[name](...args)])) });
    await act(async () => {
      clearAllStores();
      useAuthStore.setState({ activeAccountId: 'other', client: other, getClientForAccount: (() => other) as never });
      useEmailStore.setState({ mailboxes: folders, selectedMailbox: 'a', emails: [message('m1')], selectedEmail: message('m1') });
    });
    await arrive();
    expect(useEmailStore.getState().selectedEmail).toMatchObject({ bodyValues: { 1: { value: 'own m1' } } });
  });
});

describe('the rows of the folder before, while the next one loads', () => {
  const locked = () => hasOldRows(useEmailStore.getState());

  it('open nothing, by click or key, and its own do', async () => {
    await show();
    const lists = slowLists();
    await openFolder('team:a');
    expect(locked()).toBe(true);
    client.getEmail.mockClear();
    await click('m1');
    await act(async () => { fireEvent.keyDown(document.body, { key: 'j' }); });
    await wait();
    expect(client.getEmail).not.toHaveBeenCalled();
    expect(open()).toBeNull();
    await lists();
    await act(async () => { fireEvent.keyDown(document.body, { key: 'j' }); });
    await arrive();
    expect(open()).toBe('team m1');
  });

  it('are gone at once from a merged view, whose accounts are asked for their folders first', async () => {
    useAccountStore.setState({ accounts: [{ id: 'me', isConnected: true }] as never });
    let folderLists = () => {};
    await show();
    await openFolder('team:a');
    invalidateUnifiedMailboxes();
    client.getAllMailboxes.mockImplementation(() => new Promise((resolve) => { folderLists = () => resolve(folders); }));
    await act(async () => { void (seen.sidebar?.onMailboxSelect as (id: string) => unknown)(UNIFIED_MAILBOX_IDS.inbox); });
    expect(useEmailStore.getState()).toMatchObject({ emails: [], isLoading: true, isUnifiedView: true, unifiedRole: 'inbox' });
    await act(async () => { folderLists(); });
    await wait();
    expect(useEmailStore.getState().emails.map((email) => email.subject)).toContain('team m1');
    expect(useEmailStore.getState().isLoading).toBe(false);
  });

  it('make room for the message of a link that comes meanwhile', async () => {
    await show();
    const lists = slowLists();
    await openFolder('b');
    expect(locked()).toBe(true);
    await followLink({ id: 'm1', ownerAccountId: 'team' });
    await arrive();
    expect([open(), useEmailStore.getState().emails.map((email) => email.subject), locked()]).toEqual(['team m1', ['team m1'], false]);
    await lists();
    expect(useEmailStore.getState().emails.map((email) => email.subject)).toEqual(['team m1', 'team m2']);
  });

  it.each([
    ["the folder it is in, another account's", 'team:a', { id: 'm1', ownerAccountId: 'team' }, 'team', 'team'],
    ['the folder it is in, with one account', 'a', { id: 'm1' }, 'own', undefined],
  ])('make room for the message of a link while %s is the one that loads', async (_what, folder, link, whose, account) => {
    useEmailStore.setState({ selectedMailbox: 'b', emails: [message('m1', 'own', { threadId: 't-own', keywords: { $flagged: true, $seen: true } }), message('m9')] });
    await show();
    const lists = slowLists();
    await openFolder(folder);
    expect(locked()).toBe(true);
    await followLink(link);
    await arrive();
    expect(useEmailStore.getState().emails.map((email) => email.subject)).toEqual([`${whose} m1`]);
    await act(async () => { (seen.reader?.onToggleStar as () => void)(); });
    expect([client.markAsRead.mock.calls, client.toggleStar.mock.calls]).toEqual([[['m1', true, account]], [['m1', true, account]]]);
    await lists();
    expect(useEmailStore.getState().emails.map((email) => email.subject)).toEqual([`${whose} m1`, `${whose} m2`]);
  });

  it('are none while the inbox loads in place of a deleted folder, and the message of a link is the first', async () => {
    await show();
    const lists = slowLists();
    client.getAllMailboxesWithState.mockResolvedValue({ mailboxes: folders.slice(0, 3), states: {} });
    act(() => useEmailStore.getState().selectMailbox('team:b'));
    forgetFolderLists();
    await act(async () => { await useEmailStore.getInitialState().fetchMailboxes(client); });
    expect(useEmailStore.getState()).toMatchObject({ selectedMailbox: 'a', emails: [], isLoading: true });
    await followLink({ id: 'm1' });
    await arrive();
    expect(useEmailStore.getState().emails.map((email) => email.subject)).toEqual(['own m1']);
    await lists();
  });

  it("are the linked message too, once a folder is clicked before its list is there", async () => {
    await show();
    const lists = slowLists();
    await followLink({ id: 'm1', ownerAccountId: 'team' });
    await arrive();
    expect(locked()).toBe(false);
    await openFolder('b');
    expect([open(), locked()]).toEqual([null, true]);
    await lists();
    expect([useEmailStore.getState().emails.map((email) => email.subject), locked()]).toEqual([['own m1', 'own m2'], false]);
  });

  it('make room for the message Back brings while they are there', async () => {
    await show();
    const lists = slowLists();
    await openFolder('team:a');
    await act(async () => { void (seen.history?.onRestore as (entry: unknown) => unknown)({ mailboxId: 'team:a', emailId: 'm1', emailKey: 'm1', threadId: null, composerOpen: false, sidebarOpen: false, login: 'me' }); });
    await arrive();
    expect([open(), useEmailStore.getState().emails.map((email) => email.subject)]).toEqual(['team m1', ['team m1']]);
    await lists();
  });
});

describe('a Move dialog', () => {
  const ask = (more = {}) => act(async () => { useMoveDialogStore.getState().open({ emails: [message('m1')], onMove: () => {}, ...more }); });
  const isOpen = () => useMoveDialogStore.getState().request !== null;

  it('closes when another folder opens', async () => {
    await show();
    await ask();
    expect(isOpen()).toBe(true);
    await openFolder('team:a');
    expect(isOpen()).toBe(false);
  });

  it('closes with the one message it was opened for', async () => {
    let groups: ReturnType<typeof useRegisteredCommandGroups> = [];
    const Palette = () => { useEmailStore((state) => state.selectedEmail); groups = useRegisteredCommandGroups(); return null; };
    await show(<><MailApp /><Palette /></>);
    await click('m1');
    await arrive();
    await act(async () => { groups.flatMap((group) => group.commands).find(({ id }) => id === 'move')?.run(); });
    expect(await screen.findByRole('dialog')).not.toBeNull();
    await openFolder('team:a');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('stays for the messages of a folder tab', async () => {
    await show();
    await ask({ mailboxes: folders });
    await openFolder('team:a');
    expect(isOpen()).toBe(true);
    act(() => useMoveDialogStore.getState().close());
  });
});

describe('a tag opened over a merged view', () => {
  it.each([['the unified inbox', UNIFIED_MAILBOX_IDS.inbox], ['the unread mail of every folder', CROSS_VIEW_IDS.unread]])('shows its own list, and %s again without it', async (_what, mailboxId) => {
    useAccountStore.setState({ accounts: [{ id: 'me', isConnected: true }] as never });
    client.getAllMailboxes.mockResolvedValue(folders);
    client.advancedSearchEmails.mockImplementation(async (_filter: unknown, account: string) => ({ emails: [message('m1', account)], hasMore: false, total: 1 }));
    client.getEmails.mockImplementation(async (_folder: string, account = 'own', _limit?: number, _position?: number, tag?: string) => ({ emails: [message(tag ? 'tagged' : 'm1', account)], hasMore: false, total: 1 }));
    await show();
    await openFolder(mailboxId);
    const merged = useEmailStore.getState().emails.map((email) => email.subject);
    expect(merged).toContain('own m1');
    const pickTag = (tag: string | null) => act(async () => { await (seen.sidebar?.onTagSelect as (tag: string | null) => unknown)(tag); });
    await pickTag('work');
    expect(useEmailStore.getState().emails.map((email) => email.subject)).toContain('own tagged');
    expect(useEmailStore.getState().emails.map((email) => email.subject)).not.toContain('own m1');
    await pickTag(null);
    expect([useEmailStore.getState().isUnifiedView, useEmailStore.getState().selectedKeyword, useEmailStore.getState().emails.map((email) => email.subject)]).toEqual([true, null, merged]);
  });
});

describe('a conversation open on a phone', () => {
  const conversation = () => ({ threadId: 't-m1', threadKey: 't-m1', latestEmail: row('m1'), emails: [row('m1')], messageCount: 2 });
  const openConversation = async () => {
    device.phone = true;
    client.getThreadEmails.mockImplementation((async (_id: string, owner?: string) => [message('m1', owner ?? 'own')]) as never);
    await show();
    await act(async () => { void (seen.list?.onOpenConversation as (thread: unknown) => unknown)(conversation()); });
    await wait();
    expect(screen.queryByText('conversation')).not.toBeNull();
  };

  it.each([
    ['a folder', () => openFolder('team:a')],
    ['a folder of an account', () => act(async () => { void (seen.sidebar?.onAccountMailboxSelect as (account: string | null, id: string) => unknown)(null, 'team:a'); })],
    ['a tag', async () => {
      await act(async () => { void (seen.sidebar?.onTagSelect as (tag: string) => unknown)('work'); });
      await wait();
      await act(async () => { useEmailStore.setState({ emails: [message('m2', 'own', stamps)] }); });
    }],
    ['a link', async () => { await followLink({ id: 'm2', ownerAccountId: 'team' }); }],
  ])('makes room when %s is opened, and for the message picked there', async (what, leave) => {
    await openConversation();
    await leave();
    await wait();
    if (what !== 'a link') await click('m2');
    await arrive();
    expect(screen.queryByText('conversation')).toBeNull();
    expect((seen.reader?.email as Email).id).toBe('m2');
    await remove();
    expect(client.moveToTrash.mock.calls[0]?.[0]).toBe('m2');
  });

  const jump = async (emailId: string | null) => { void (seen.history?.onRestore as (entry: unknown) => unknown)({ mailboxId: 'team:a', emailId, emailKey: emailId, threadId: 't-m1', composerOpen: false, sidebarOpen: false, login: 'me' }); };

  it.each([
    ['a jump in the history', () => jump(null)],
    ['a switch of logins', async () => {
      clearAllStores();
      useAuthStore.setState({ activeAccountId: 'other', getClientForAccount: (() => client) as never });
      useEmailStore.setState({ mailboxes: folders, selectedMailbox: 'a', emails: [message('m1')] });
    }],
  ])('goes with its folder after %s, and the list shows', async (_what, leave) => {
    await openConversation();
    await act(leave);
    await wait();
    expect(screen.queryByText('conversation')).toBeNull();
    expect(useUIStore.getState().activeView).toBe('list');
  });

  it('goes with its folder, and the message a jump in the history names shows', async () => {
    await openConversation();
    await act(() => jump('m1'));
    await arrive();
    expect([open(), useUIStore.getState().activeView]).toEqual(['team m1', 'viewer']);
  });

  it('or a single message: the list shows when its folder is deleted', async () => {
    device.phone = true;
    client.getAllMailboxesWithState.mockResolvedValue({ mailboxes: folders.slice(0, 3), states: {} });
    await show();
    await openFolder('team:b');
    await click('m1');
    await arrive();
    expect([open(), useUIStore.getState().activeView]).toEqual(['team m1', 'viewer']);
    await act(async () => { await useEmailStore.getInitialState().fetchMailboxes(client); });
    await wait();
    expect([useEmailStore.getState().selectedMailbox, open(), useUIStore.getState().activeView]).toEqual(['a', null, 'list']);
  });

  it('does not come back when its messages arrive late', async () => {
    await openConversation();
    let late = () => {};
    client.getThreadEmails.mockImplementation((() => new Promise((resolve) => { late = () => resolve([message('m1')]); })) as never);
    await act(async () => { void (seen.list?.onOpenConversation as (thread: unknown) => unknown)(conversation()); });
    await openFolder('team:a');
    await act(async () => { late(); });
    await wait();
    expect(screen.queryByText('conversation')).toBeNull();
  });

  it.each([['the shared account', 'a', 'team', 'team:a'], ['the own account', 'team:a', undefined, 'a']])('opens from a link with its folder, and is deleted there: one of %s', async (_whose, from, account, folder) => {
    device.phone = true;
    client.getThreadEmails.mockImplementation((async (_id: string, owner?: string) => [message('m1', owner ?? 'own')]) as never);
    await show();
    await openFolder(from);
    await followLink({ kind: 'thread', id: 't-m1', ownerAccountId: account });
    expect(screen.queryByText('conversation')).not.toBeNull();
    expect(useEmailStore.getState().selectedMailbox).toBe(folder);
    await remove((seen.conversation?.actions as { onDelete: () => void }).onDelete);
    expect(client.moveToTrash.mock.calls).toEqual([['m1', 'b', account, false]]);
  });
});
