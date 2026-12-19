import React from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';
import { useUIStore } from '@/stores/ui-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';

// Reloading a message of a shared account's inbox: the address went to the
// own inbox's folder while the message loaded, and came back once it was
// open. The address stays as it was loaded until the link is applied, and
// the message is then pushed on top of its folder's list.

const nav = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn(), back: vi.fn(), prefetch: vi.fn() }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => nav,
  usePathname: () => '/en',
  Link: ({ children }: { children: React.ReactNode }) => children,
}));
const reader = vi.hoisted(() => ({ shown: [] as (string | null)[] }));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ email }: { email: { id: string } | null }) => {
    reader.shown.push(email?.id ?? null);
    return <div data-testid="viewer" />;
  },
}));
vi.mock('@/components/email/email-list', () => ({ EmailList: () => <div data-testid="list" /> }));
vi.mock('@/components/email/email-composer', () => ({ EmailComposer: () => null }));
vi.mock('@/components/layout/sidebar', () => ({ Sidebar: () => null }));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/layout/mobile-header', () => ({ MobileHeader: () => null }));
vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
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
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
  useIsDesktop: () => true,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));

const { MailApp } = await import('../mail-app');

function folder(id: string, accountId: string, isShared: boolean): Mailbox {
  return {
    id, originalId: isShared ? 'inbox' : id, name: 'Inbox', role: 'inbox', accountId, isShared,
    sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0, isSubscribed: true,
  } as Mailbox;
}
const OWN_INBOX = folder('a', 'cf', false);
const SHARED_INBOX = folder('shr:inbox', 'shr', true);
const LINK = '/mail/message/m9?owner=shr';
const MESSAGE = {
  id: 'm9', threadId: 't9', subject: 'Shared', receivedAt: '2026-12-01T10:00:00Z', keywords: { $seen: true },
  mailboxIds: { inbox: true }, from: [{ email: 'sam@example.org' }], to: [{ email: 'team@example.org' }],
} as unknown as Email;

let answer: (email: Email | null) => void = () => {};

beforeEach(() => {
  reader.shown = [];
  answer = () => {};
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  window.history.replaceState(null, '', LINK);
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useUIStore.setState({ activeView: 'list' });
  const client = {
    getAccountId: () => 'cf', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getMailboxes: vi.fn().mockResolvedValue([OWN_INBOX, SHARED_INBOX]),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: () => client as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({
    enableUnifiedMailbox: false, interfaceLayout: 'default', mailLayout: 'split', disableThreading: true, proInterface: false,
  } as never);
  useEmailStore.setState({
    emails: [], selectedEmail: null, selectedMailbox: SHARED_INBOX.id, selectedKeyword: null,
    mailboxes: [OWN_INBOX, SHARED_INBOX],
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    selectedEmailKeys: new Set(), unreadSection: null,
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
    // The message arrives when the test says so, selected as the store does.
    fetchEmailContent: vi.fn((_client: unknown, _id: string, _owner?: string, options?: { select?: boolean }) =>
      new Promise<Email | null>((resolve) => {
        answer = (email) => {
          if (email && options?.select !== false) useEmailStore.setState({ selectedEmail: email });
          resolve(email);
        };
      })),
  } as never);
});
afterEach(() => {
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const address = () => `${window.location.pathname}${window.location.search}`;

describe('the address of a page loaded on a message link', () => {
  it('stays as loaded while the message loads, then names the message in its folder', async () => {
    render(<MailApp linkSegments={['message', 'm9']} />);
    await waitFor(() => expect(useEmailStore.getState().fetchEmailContent).toHaveBeenCalled());
    expect(address()).toBe(LINK);

    await act(async () => { answer(MESSAGE); });
    const entry = () => (window.history.state as { __mailNav?: { emailId: string | null; mailboxId: string | null } } | null)?.__mailNav;
    await waitFor(() => expect(entry()?.emailId).toBe('m9'));
    expect(entry()?.mailboxId).toBe(SHARED_INBOX.id);
    expect(address()).toBe(LINK);
  });
});

// A message in another folder than the one on screen: the list showed the
// first folder's mail until the message's folder had loaded in the background.
describe('a linked message in another folder', () => {
  it('selects its folder before that folder loads, and keeps the message open', async () => {
    useEmailStore.setState({ selectedMailbox: OWN_INBOX.id });
    const fetchEmails = vi.fn((_client: unknown, id?: string) => (id === SHARED_INBOX.id ? new Promise<void>(() => {}) : Promise.resolve()));
    useEmailStore.setState({ fetchEmails } as never);
    render(<MailApp linkSegments={['message', 'm9']} />);
    await waitFor(() => expect(useEmailStore.getState().fetchEmailContent).toHaveBeenCalled());

    await act(async () => { answer(MESSAGE); });
    // The folder's list is still loading: it is selected already, under the open message.
    await waitFor(() => expect(useEmailStore.getState().selectedMailbox).toBe(SHARED_INBOX.id));
    expect(fetchEmails).toHaveBeenCalledWith(expect.anything(), SHARED_INBOX.id);
    expect(useEmailStore.getState().selectedEmail?.id).toBe('m9');
    const opened = reader.shown.indexOf('m9');
    expect(opened).toBeGreaterThanOrEqual(0);
    expect(reader.shown.slice(opened)).not.toContain(null);
  });
});
