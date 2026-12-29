import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClientDouble, type ClientDouble } from '@/lib/__tests__/helpers/client-double';
import { clearAllStores } from '@/lib/account-state-manager';
import { openMailLink, resetMailLinks } from '@/lib/desktop/mail-links';
import { forgetEmailPrefetches } from '@/lib/email-prefetch';
import { UNIFIED_MAILBOX_IDS, type Email, type Mailbox } from '@/lib/jmap/types';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { withoutGoneFolder } from '@/stores/email/list-requests';
import { usePluginStore } from '@/stores/plugin-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { useUIStore } from '@/stores/ui-store';

// A message takes a while to arrive, and the folder on screen changes, or is
// only read again, before it does.

vi.mock('next/dynamic', async () => (await import('./helpers/mail-app-mocks')).lazyDynamic());
const seen = vi.hoisted(() => ({ list: null as Record<string, unknown> | null, sidebar: null as Record<string, unknown> | null, reader: null as Record<string, unknown> | null }));
vi.mock('@/components/email/email-viewer', () => ({ EmailViewer: (props: Record<string, unknown>) => { seen.reader = props; return <div>reader</div>; } }));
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
vi.mock('@/hooks/use-browser-navigation', () => ({ useBrowserNavigation: () => {} }));
vi.mock('@/hooks/use-media-query', async () => (await import('./helpers/mail-app-mocks')).desktopScreen());
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));

const { MailApp } = await import('../mail-app');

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

let client: ClientDouble;
type Answer = (answer?: Email | Error | null) => void;
/** Answers the message asked for last: at once, or `arrive` with what follows from it. */
let answer: Answer;
const arrive = async (...given: Parameters<Answer>) => { await act(async () => { answer(...given); }); await wait(); };
const wait = (ms = 60) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const open = () => useEmailStore.getState().selectedEmail?.subject ?? null;
const row = (id: string) => useEmailStore.getState().emails.find((email) => email.id === id)!;
const click = async (id: string) => { await act(async () => { void (seen.list?.onEmailSelect as (email: Email) => unknown)(row(id)); }); };
const openFolder = async (id: string) => { await act(async () => { void (seen.sidebar?.onMailboxSelect as (id: string) => unknown)(id); }); await wait(); };
const show = async () => { render(<MailApp />); await screen.findByText('message list', {}, { timeout: 8000 }); await wait(); };

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  resetMailLinks();
  forgetEmailPrefetches();
  client = makeClientDouble({
    getAccountId: () => 'own', getMailboxes: async () => folders,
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
const followLink = async (link: { id: string; ownerAccountId?: string; folderRef?: string }) => {
  await act(async () => { openMailLink({ kind: 'message', ...link }, undefined, () => {}); });
  await wait();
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

  it('stays closed when it came from a link that opened its folder, and the next one goes on loading', async () => {
    await show();
    await followLink({ id: 'm1', folderRef: 'b' });
    expect(useEmailStore.getState().selectedMailbox).toBe('b');
    const late = answer;
    await openFolder('team:a');
    await click('m2');
    await act(async () => { late(); });
    await wait();
    expect(open()).toBeNull();
    expect(useEmailStore.getState().isLoadingEmail).toBe(true);
    expect(client.getThread).not.toHaveBeenCalledWith('t-m1', undefined);
    await arrive();
    expect(open()).toBe('team m2');
  });

  it('is not reported missing there', async () => {
    await show();
    await followLink({ id: 'm1', folderRef: 'b' });
    await openFolder('team:a');
    await arrive(null);
    expect(useToastStore.getState().toasts).toEqual([]);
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
      await followLink({ id: 'm1', ownerAccountId: 'team', folderRef: 'team:a' });
      await act(async () => { late(); });
      await wait();
      expect(useEmailStore.getState().isLoadingEmail).toBe(true);
      await arrive();
      expect(open()).toBe('team m1');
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
    await arrive();
    expect(open()).toBe('own m3');
  });

  it('stays closed when the scheduled messages of another account are opened', async () => {
    Object.assign(client, { hasScheduledMailbox: () => true });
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
    // A phone shows the reader while the message is on its way.
    act(() => { useUIStore.setState({ activeView: 'viewer' }); });
    await act(async () => { useEmailStore.setState((state) => ({ ...withoutGoneFolder(state), selectedMailbox: 'b' })); });
    await arrive();
    expect(open()).toBeNull();
    expect(useUIStore.getState().activeView).toBe('list');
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

  it('opens from a link that opens its folder first', async () => {
    await show();
    await followLink({ id: 'm1', ownerAccountId: 'team', folderRef: 'team:a' });
    await arrive();
    expect(useEmailStore.getState().selectedMailbox).toBe('team:a');
    expect(open()).toBe('team m1');
  });
});
