import React, { Suspense, lazy } from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { clearPendingDeepLinks, setPendingDeepLink } from '@/lib/deep-link-handoff';
import { EmbeddedContext } from '@/hooks/use-is-embedded';
import { useProTabStore } from '@/stores/pro-tab-store';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';

// The Pro shell's address of a message or conversation (a reload of it, or the
// same address pasted) reaches the Pro mail surface through the handoff. It
// opens the message tab of the login and account it names. While several
// logins are signed in, an address that names no login opens nothing and
// reads nothing through the active login: its ids name other messages and
// conversations there, here the own one while the address was written for
// the team's. Thread ids repeat across accounts and logins exactly as message
// ids do. With one login, as most users have, such an address (a bookmark from
// before addresses named one, a URL copied from the standard layout, which
// keeps the short form for one login) can only mean that login's, and opens.
//
// A cold load of such an address renders the standard mail page first, under
// the Pro shell's takeover, before the redirect to the shell. That page must
// leave the address to the shell: not read the id through the active login,
// open the message in the reader or mark it read on its own.

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
vi.mock('@/components/email/email-viewer', () => ({ EmailViewer: () => <div>reader</div> }));
vi.mock('@/components/email/email-composer', () => ({ EmailComposer: () => null }));
vi.mock('@/components/layout/sidebar', () => ({ Sidebar: () => null }));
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
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
  useIsDesktop: () => true,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));
vi.mock('@/components/email/email-list', () => ({ EmailList: () => <div>message list</div> }));

const { MailApp } = await import('../mail-app');

function mailbox(id: string, role: string | undefined, accountId: string, shared = false): Mailbox {
  return {
    id: shared ? `${accountId}:${id}` : id, originalId: id, name: role ?? id, role, accountId, isShared: shared,
    sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0, isSubscribed: true,
  } as Mailbox;
}
const folders = [mailbox('a', 'inbox', 'cf'), mailbox('a', 'inbox', 'ce', true)];
const ID = 'eaaaaab';
const THREAD = 'c';
const own = { id: ID, threadId: THREAD, subject: 'OWN private note', receivedAt: '2026-11-11T10:00:00Z', keywords: {}, mailboxIds: { a: true }, from: [{ email: 'sam@example.org' }], to: [{ email: 'a@example.org' }] };
let getEmail: ReturnType<typeof vi.fn>;
let getThreadEmails: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  clearPendingDeepLinks();
  getEmail = vi.fn().mockResolvedValue(own);
  getThreadEmails = vi.fn().mockResolvedValue([own]);
  const client = makeClientDouble({
    getAccountId: () => 'cf', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getMailboxes: vi.fn().mockResolvedValue(folders), getEmail,
    getThreadEmails,
    getSharedAccounts: () => ['cf', 'ce'].map((id) => ({ id, name: id, isPrimary: id === 'cf', capabilities: { mail: true } })),
  });
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, mailLayout: 'split', proInterface: false } as never);
  useEmailStore.setState({
    emails: [], selectedEmail: null, selectedMailbox: 'a', selectedKeyword: null, mailboxes: folders,
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', selectedEmailKeys: new Set(),
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
  } as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const tabsOf = (id: string) => useProTabStore.getState().tabs.filter((tab) => tab.emailData?.emailId === id);
/** Lets the page act on the address: what it reads and opens is settled well within this. */
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(300); });

/** The address handed to the Pro shell's mail surface. */
async function openAddress(segments: string[], search?: string) {
  render(<EmbeddedContext.Provider value><MailApp /></EmbeddedContext.Provider>);
  await screen.findByText('message list', {}, { timeout: 5000 });
  act(() => { setPendingDeepLink('mail', segments, search); });
  await settle();
}

/** The standard mail page loaded on the address. */
async function loadStandardPage(segments: string[]) {
  render(<MailApp linkSegments={segments} />);
  await screen.findByText('message list', {}, { timeout: 5000 });
  await settle();
}

const entry = (id: string) => ({ id, label: id, email: id, username: id, serverUrl: 'https://mail.example', isConnected: true }) as never;
const originalAccounts = useAccountStore.getState().accounts;
const refusals = () => useToastStore.getState().toasts.filter((toast) => toast.title === 'account_routing.link_names_no_account');

describe('an address of the Pro shell that reaches its mail surface, while two logins are signed in', () => {
  beforeEach(() => {
    useAccountStore.setState({ accounts: [entry('login-a'), entry('login-b')] });
    useProTabStore.setState({ tabs: useProTabStore.getState().tabs.filter((tab) => tab.emailData?.emailId !== ID) });
  });
  afterEach(() => useAccountStore.setState({ accounts: originalAccounts }));

  it('opens the message tab of the login and account it names', async () => {
    await openAddress(['message', ID], '?account=login-a&owner=ce');
    expect(tabsOf(ID).map((tab) => tab.emailData)).toEqual([expect.objectContaining({ clientAccountId: 'login-a', accountId: 'ce' })]);
  });

  it('opens nothing when it names no login, and says why', async () => {
    await openAddress(['message', ID]);
    expect(tabsOf(ID)).toEqual([]);
    expect(useToastStore.getState().toasts.length).toBeGreaterThan(0);
  });
});

describe('an address of the Mail tab, naming the folder and the message open beside it', () => {
  beforeEach(() => {
    useAccountStore.setState({ accounts: [entry('login-a')] });
    useProTabStore.setState({ tabs: useProTabStore.getState().tabs.filter((tab) => tab.emailData?.emailId !== ID) });
  });
  afterEach(() => useAccountStore.setState({ accounts: originalAccounts }));

  // The Mail tab writes its folder and open message into the address. A
  // reload of it is the Mail tab's view state, not a message permalink: the
  // message belongs in the reader beside the list (#2239).
  it('restores the message in the Mail tab instead of opening it as an email tab', async () => {
    await openAddress(['message', ID], '?account=login-a&folder=a');
    expect(tabsOf(ID)).toEqual([]);
    expect(useEmailStore.getState().selectedEmail?.id).toBe(ID);
  });

  it('shows the folder it names, not the first one the message is filed in', async () => {
    const work = mailbox('w', undefined, 'cf');
    useEmailStore.setState({ mailboxes: [...folders, work] } as never);
    getEmail.mockResolvedValue({ ...own, mailboxIds: { a: true, w: true } });
    await openAddress(['message', ID], '?account=login-a&folder=w');
    expect(useEmailStore.getState().selectedMailbox).toBe('w');
    expect(useEmailStore.getState().selectedEmail?.id).toBe(ID);
  });

  it('shows the unified view it names, for a message of a shared account too', async () => {
    await openAddress(['message', ID], '?account=login-a&owner=ce&folder=unified-inbox');
    expect(useEmailStore.getState().selectedMailbox).toBe('__unified_inbox__');
    expect(useEmailStore.getState().isUnifiedView).toBe(true);
    expect(useEmailStore.getState().selectedEmail?.id).toBe(ID);
  });

  it("shows the message's own folder when the one it names is gone", async () => {
    useEmailStore.setState({ selectedMailbox: 'elsewhere' } as never);
    await openAddress(['message', ID], '?account=login-a&folder=gone');
    expect(useEmailStore.getState().selectedMailbox).toBe('a');
    expect(useEmailStore.getState().selectedEmail?.id).toBe(ID);
  });
});

describe('an address without a login in the Pro shell, with one login', () => {
  beforeEach(() => {
    useAccountStore.setState({ accounts: [{ id: 'login-a', label: 'a', email: 'a@example.org', username: 'a@example.org', serverUrl: 'https://mail.example', isConnected: true } as never] });
    useProTabStore.setState({ tabs: useProTabStore.getState().tabs.filter((tab) => tab.emailData?.emailId !== ID) });
  });
  afterEach(() => useAccountStore.setState({ accounts: originalAccounts }));

  it('opens the message tab of that login, and refuses nothing', async () => {
    await openAddress(['message', ID]);
    expect(tabsOf(ID).map((tab) => tab.emailData)).toEqual([expect.objectContaining({ clientAccountId: 'login-a' })]);
    expect(useToastStore.getState().toasts.filter((toast) => toast.title === 'account_routing.link_names_no_account')).toEqual([]);
  });
});

describe('addresses of the Pro shell that name no login, while two logins are signed in', () => {
  beforeEach(() => {
    useAccountStore.setState({ accounts: [entry('login-a'), entry('login-b')] });
    useProTabStore.setState({ tabs: useProTabStore.getState().tabs.filter((tab) => tab.emailData?.emailId !== ID) });
  });
  afterEach(() => useAccountStore.setState({ accounts: originalAccounts }));

  it('a conversation address opens nothing and reads nothing through the active login', async () => {
    await openAddress(['thread', THREAD]);
    expect(getThreadEmails).not.toHaveBeenCalled();
    expect(getEmail).not.toHaveBeenCalled();
    expect(useEmailStore.getState().selectedEmail).toBeNull();
    expect(tabsOf(ID)).toEqual([]);
  });

  it('a conversation address that names its login is read through that login', async () => {
    await openAddress(['thread', THREAD], '?account=login-a');
    expect(getThreadEmails).toHaveBeenCalledWith(THREAD, undefined);
  });

  it('a message address that names an owner account but no login opens nothing', async () => {
    await openAddress(['message', ID], '?owner=ce');
    expect(tabsOf(ID)).toEqual([]);
    expect(getEmail).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts.length).toBeGreaterThan(0);
  });

  it('the address form from before paths (?email=) opens nothing', async () => {
    await openAddress([], '?email=' + ID);
    expect(tabsOf(ID)).toEqual([]);
    expect(getEmail).not.toHaveBeenCalled();
  });
});

describe('addresses of the Pro shell that name no login, with one login', () => {
  beforeEach(() => {
    useAccountStore.setState({ accounts: [entry('login-a')] });
    useProTabStore.setState({ tabs: useProTabStore.getState().tabs.filter((tab) => tab.emailData?.emailId !== ID) });
  });
  afterEach(() => useAccountStore.setState({ accounts: originalAccounts }));

  it('a conversation address opens that login\'s conversation, as before', async () => {
    await openAddress(['thread', THREAD]);
    expect(getThreadEmails).toHaveBeenCalledWith(THREAD, undefined);
    expect(refusals()).toEqual([]);
  });

  it('a message address that names an owner account opens that login\'s tab of it', async () => {
    await openAddress(['message', ID], '?owner=ce');
    expect(tabsOf(ID).map((tab) => tab.emailData)).toEqual([expect.objectContaining({ clientAccountId: 'login-a', accountId: 'ce' })]);
    expect(refusals()).toEqual([]);
  });

  it('the address form from before paths (?email=) opens that login\'s tab of it', async () => {
    await openAddress([], '?email=' + ID);
    expect(tabsOf(ID).map((tab) => tab.emailData)).toEqual([expect.objectContaining({ clientAccountId: 'login-a' })]);
    expect(refusals()).toEqual([]);
  });
});

describe('the standard mail page while the Pro shell takes over (cold load of an address)', () => {
  beforeEach(() => {
    useSettingsStore.setState({ proInterface: true } as never);
    useAccountStore.setState({ accounts: [entry('login-a'), entry('login-b')] });
  });
  afterEach(() => useAccountStore.setState({ accounts: originalAccounts }));

  it('does not open a message address that names no login by itself', async () => {
    await loadStandardPage(['message', ID]);
    expect(getEmail).not.toHaveBeenCalled();
    expect(useEmailStore.getState().selectedEmail).toBeNull();
  });

  it('with one login, leaves the address to the shell all the same, which opens that login\'s tab of it', async () => {
    useAccountStore.setState({ accounts: [entry('login-a')] });
    await loadStandardPage(['message', ID]);
    expect(getEmail).not.toHaveBeenCalled();
    expect(useEmailStore.getState().selectedEmail).toBeNull();
  });

  it('control: with the Pro interface off, the same address opens the login’s own message', async () => {
    useSettingsStore.setState({ proInterface: false } as never);
    // The standard layout opens an address without a login for a single login only.
    useAccountStore.setState({ accounts: [entry('login-a')] });
    await loadStandardPage(['message', ID]);
    expect(getEmail).toHaveBeenCalled();
    expect(getEmail.mock.calls[0][0]).toBe(ID);
  });
});
