import React, { Profiler, Suspense, lazy } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllHooks } from '@/lib/plugin-hooks';

// The list publishes its rows after it draws (a search's results, a cleared
// search, a folded date group). The mail page follows them only for whether
// the reader's Next and Previous exist: which message a press opens is worked
// out when it is pressed, so other rows around the open message draw nothing.

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
const viewer = vi.hoisted(() => ({ renders: 0, next: undefined as (() => void) | undefined, prev: undefined as (() => void) | undefined }));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ email, onNavigateNext, onNavigatePrev }: { email?: { subject?: string } | null; onNavigateNext?: () => void; onNavigatePrev?: () => void }) => {
    viewer.renders++;
    viewer.next = onNavigateNext;
    viewer.prev = onNavigatePrev;
    return <div>reading {email?.subject}</div>;
  },
}));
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

function mailbox(id: string, role: string): Mailbox {
  return {
    id, name: role, role, sortOrder: 0, totalEmails: 4, unreadEmails: 0, totalThreads: 4, unreadThreads: 0, isSubscribed: true,
  } as Mailbox;
}
const folders = [mailbox('inbox', 'inbox'), mailbox('trash', 'trash')];
function message(id: string, hour: number): Email {
  return {
    id, threadId: `t-${id}`, subject: id, receivedAt: `2026-10-26T${String(hour).padStart(2, '0')}:00:00Z`,
    keywords: { $seen: true }, mailboxIds: { inbox: true },
  } as unknown as Email;
}
const [a, b, open, c] = [message('a', 12), message('b', 11), message('open', 10), message('c', 9)];
const inbox = [a, b, open, c];
const row = (email: Email) => ({ key: email.id, members: [email.id] });

let client: Record<string, ReturnType<typeof vi.fn> | (() => unknown)>;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  viewer.renders = 0;
  client = {
    getAccountId: () => 'acc', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getMailboxes: vi.fn().mockResolvedValue(folders),
    getEmail: vi.fn(async (id: string) => inbox.find((email) => email.id === id) ?? null),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, mailLayout: 'split', markAsReadDelay: -1 } as never);
  useEmailStore.setState({
    emails: inbox, selectedEmail: open, selectedMailbox: 'inbox', selectedKeyword: null, mailboxes: folders,
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    selectedEmailKeys: new Set(), listRows: inbox.map(row), listRowsEmails: inbox,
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

describe('the mail page around the reader\'s Next and Previous', () => {
  it('draws nothing when the list\'s rows change but both still exist', async () => {
    let pageCommits = 0;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Profiler id="mail" onRender={() => { pageCommits++; }}><MailApp /></Profiler>);
    await screen.findByText('reading open', {}, { timeout: 5000 });
    // Let the mount settle (late effects, the folder list).
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(viewer.next).toBeTypeOf('function');
    expect(viewer.prev).toBeTypeOf('function');
    const before = { pageCommits, viewer: viewer.renders };

    // A date group folds `b` away: Previous now opens `a`, Next still `c`.
    act(() => { useEmailStore.getState().setListRows([row(a), row(open), row(c)], inbox); });
    // The rows come back in another order (another date group unfolds).
    act(() => { useEmailStore.getState().setListRows([row(b), row(a), row(open), row(c)], inbox); });
    expect(pageCommits).toBe(before.pageCommits);
    expect(viewer.renders).toBe(before.viewer);

    // Previous opens the message before the open one in the rows of now.
    act(() => { viewer.prev?.(); });
    await waitFor(() => expect(useEmailStore.getState().selectedEmail?.id).toBe('a'));
  });

  it('draws again when Next goes away', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<MailApp />);
    await screen.findByText('reading open', {}, { timeout: 5000 });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(viewer.next).toBeTypeOf('function');

    // A date group folds `c` away: the open message is the last row.
    act(() => { useEmailStore.getState().setListRows([row(a), row(b), row(open)], inbox); });
    expect(viewer.next).toBeUndefined();
    expect(viewer.prev).toBeTypeOf('function');
  });

  it('draws the page once when a cleared search brings the open message back, not again when the list\'s rows follow', async () => {
    // A search's results, without the open message: no Next, no Previous.
    const results = [message('x', 8), message('y', 7)];
    useEmailStore.setState({ emails: results, listRows: results.map(row), listRowsEmails: results } as never);
    let pageCommits = 0;
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<Profiler id="mail" onRender={() => { pageCommits++; }}><MailApp /></Profiler>);
    await screen.findByText('reading open', {}, { timeout: 5000 });
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(viewer.next).toBeUndefined();
    const before = { pageCommits, viewer: viewer.renders };

    // The search is cleared: the folder's messages draw, and the list
    // publishes their rows after it drew.
    act(() => { useEmailStore.setState({ emails: inbox }); });
    act(() => { useEmailStore.getState().setListRows(inbox.map(row), inbox); });
    expect(pageCommits).toBe(before.pageCommits + 1);
    expect(viewer.renders).toBe(before.viewer + 1);
    expect(viewer.next).toBeTypeOf('function');
    expect(viewer.prev).toBeTypeOf('function');
  });
});
