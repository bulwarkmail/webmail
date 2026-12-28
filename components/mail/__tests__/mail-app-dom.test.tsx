import React, { Suspense, lazy } from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { usePolicyStore } from '@/stores/policy-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { useUIStore } from '@/stores/ui-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';

// What the mail page draws in each of its layouts: the markup around the
// list, the reader and the folder sidebar, with the list, the reader and the
// composer as stand-ins. Splitting the page's render into parts must not
// change it.

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
const list = vi.hoisted(() => ({ select: undefined as ((email: Email) => void) | undefined }));
vi.mock('@/components/email/email-list', () => ({
  EmailList: ({ onEmailSelect }: { onEmailSelect?: (email: Email) => void }) => {
    list.select = onEmailSelect;
    return <div>message list</div>;
  },
}));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ email }: { email?: { subject?: string } | null }) => <div>reading {email?.subject}</div>,
}));
vi.mock('@/components/email/email-composer', () => ({ EmailComposer: () => null }));
const search = vi.hoisted(() => ({ submit: undefined as ((query: string) => void) | undefined }));
vi.mock('@/components/search/search-box', () => ({
  SearchBox: ({ onSubmit }: { onSubmit?: (query: string) => void }) => {
    search.submit = onSubmit;
    return null;
  },
}));
vi.mock('@/components/layout/account-switcher', () => ({ AccountSwitcher: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/email/message-list-tabs', () => ({ useMessageListPanelProps: (id: string) => ({ id }), MessageListTabs: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({ useTour: () => ({ activeTour: null, registerStep: vi.fn(), startTour: vi.fn(), resetTourCompletion: vi.fn(), endTour: vi.fn() }) }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }) }));
vi.mock('@/hooks/use-stalwart-admin', () => ({ useStalwartAdmin: () => false }));
vi.mock('@/hooks/use-identity-sync', () => ({ useIdentitySync: () => {} }));
vi.mock('@/hooks/use-pro-multi-account-identities', () => ({ useProMultiAccountIdentities: () => [] }));
vi.mock('@/hooks/use-pro-multi-account-mailboxes', () => ({ useProMultiAccountMailboxes: () => {} }));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => null, canWopiOpen: () => false }));
vi.mock('@/hooks/use-browser-navigation', () => ({ useBrowserNavigation: () => {} }));
const device = vi.hoisted(() => ({ isMobile: false }));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: device.isMobile, isTablet: false, isDesktop: !device.isMobile, isCompact: false }),
  useMediaQuery: () => false,
  useIsDesktop: () => true,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));

const { MailApp } = await import('../mail-app');

function mailbox(id: string, role: string | null, name = role ?? id): Mailbox {
  return {
    id, name, role, sortOrder: 0, totalEmails: 4, unreadEmails: 1, totalThreads: 4, unreadThreads: 1, isSubscribed: true,
    myRights: { mayAddItems: true, mayRemoveItems: true, mayCreateChild: true, mayRename: true, mayDelete: true },
  } as unknown as Mailbox;
}
const folders = [
  mailbox('inbox', 'inbox'), mailbox('drafts', 'drafts'), mailbox('sent', 'sent'), mailbox('trash', 'trash'),
  mailbox('projects', null, 'Projects'), mailbox('family', null, 'Family'),
];
function message(id: string, hour: number, mailboxId = 'inbox'): Email {
  return {
    id, threadId: `t-${id}`, subject: id, receivedAt: `2026-10-26T${String(hour).padStart(2, '0')}:00:00Z`,
    keywords: { $seen: true }, mailboxIds: { [mailboxId]: true }, from: [{ email: `${id}@example.org` }],
  } as unknown as Email;
}
const inbox = [message('a', 12), message('b', 11), message('open', 10), message('c', 9)];
const trash = [message('t1', 8, 'trash'), message('t2', 7, 'trash')];
const row = (email: Email) => ({ key: email.id, members: [email.id] });

let client: ReturnType<typeof makeClientDouble>;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  client = makeClientDouble({
    getMailboxes: async () => folders,
    getEmail: async (id: string) => [...inbox, ...trash].find((email) => email.id === id) ?? null,
  });
  // The organisation's policy is in: without one a signed-in page says so in a line at the top.
  usePolicyStore.setState({ loaded: true, source: 'server' });
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  // Every setting a state below changes starts from the plain layout.
  useSettingsStore.setState({ enableUnifiedMailbox: false, mailLayout: 'split', interfaceLayout: 'default', markAsReadDelay: -1, hideAccountSwitcher: true } as never);
  useUIStore.setState({ activeView: 'list', sidebarOpen: false } as never);
  const fetchEmails = vi.fn(async (_client: unknown, mailboxId?: string) => {
    const emails = mailboxId === 'trash' ? trash : inbox;
    useEmailStore.setState({ emails, isLoading: false, listRows: emails.map(row), listRowsEmails: emails } as never);
  });
  // As the store does: the query and the loading state first, then the hits.
  const searchEmails = vi.fn(async (_client: unknown, query: string) => {
    useEmailStore.setState({ searchQuery: query, isLoading: true } as never);
    await Promise.resolve();
    const hits = [inbox[0], inbox[2]];
    useEmailStore.setState({ emails: hits, isLoading: false, listRows: hits.map(row), listRowsEmails: hits } as never);
  });
  useEmailStore.setState({
    emails: inbox, selectedEmail: null, selectedMailbox: 'inbox', selectedKeyword: null, mailboxes: folders,
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    selectedEmailKeys: new Set(), listRows: inbox.map(row), listRowsEmails: inbox,
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails, searchEmails,
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
  } as never);
});
afterEach(() => {
  vi.useRealTimers();
  device.isMobile = false;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = inbox[2];
const states: Array<[string, () => void]> = [
  ['the list alone', () => {}],
  ['a message open', () => { useEmailStore.setState({ selectedEmail: open } as never); }],
  ['a search', () => { useEmailStore.setState({ searchQuery: 'report' } as never); }],
  ['the focus layout with a message open', () => {
    useSettingsStore.setState({ mailLayout: 'focus' } as never);
    useEmailStore.setState({ selectedEmail: open } as never);
  }],
  ['the horizontal layout with a message open', () => {
    useSettingsStore.setState({ mailLayout: 'horizontal' } as never);
    useEmailStore.setState({ selectedEmail: open } as never);
  }],
  ['Mountain View with a message open', () => {
    useSettingsStore.setState({ interfaceLayout: 'mountain-view' } as never);
    useEmailStore.setState({ selectedEmail: open } as never);
  }],
  ['Mountain View, the list alone', () => { useSettingsStore.setState({ interfaceLayout: 'mountain-view' } as never); }],
  ['a phone, the list', () => {
    device.isMobile = true;
    useUIStore.setState({ activeView: 'list', sidebarOpen: false } as never);
  }],
  ['a phone, a message open', () => {
    device.isMobile = true;
    useUIStore.setState({ activeView: 'viewer', sidebarOpen: false } as never);
    useEmailStore.setState({ selectedEmail: open } as never);
  }],
  ['a phone, the folder drawer open', () => {
    device.isMobile = true;
    useUIStore.setState({ activeView: 'list', sidebarOpen: true } as never);
  }],
  ['ticked rows beside an open message', () => {
    useEmailStore.setState({ selectedEmail: open, selectedEmailKeys: new Set(['a', 'b']) } as never);
  }],
  ['Mountain View, ticked rows beside an open message', () => {
    useSettingsStore.setState({ interfaceLayout: 'mountain-view' } as never);
    useEmailStore.setState({ selectedEmail: open, selectedEmailKeys: new Set(['a', 'b']) } as never);
  }],
];

describe("the mail page's markup", () => {
  it.each(states)('%s', async (_name, setUp) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    setUp();
    const { container } = render(<MailApp />);
    await screen.findByText('message list', {}, { timeout: 5000 });
    await act(async () => { await vi.advanceTimersByTimeAsync(400); });
    expect(container.innerHTML).toMatchSnapshot();
  });
});
