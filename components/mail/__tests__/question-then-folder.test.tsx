import React, { Suspense, lazy } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { placesAsShown } from '@/lib/__tests__/helpers/places';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllHooks } from '@/lib/plugin-hooks';

// A question is about a message of the folder it was asked in. Ids are the same in every
// account, so with a shared mailbox's folder open behind it a yes would mean another message.
vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
const sidebar = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
const reader = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: (props: Record<string, unknown>) => {
    reader.props = props;
    return <div>reader</div>;
  },
}));
vi.mock('@/components/email/email-composer', () => ({ EmailComposer: () => null }));
vi.mock('@/components/layout/sidebar', () => ({
  Sidebar: (props: Record<string, unknown>) => {
    sidebar.props = props;
    return null;
  },
}));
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
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
  useIsDesktop: () => true,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));
const list = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock('@/components/email/email-list', () => ({
  EmailList: (props: Record<string, unknown>) => {
    list.props = props;
    return <div>message list</div>;
  },
}));

const { MailApp } = await import('../mail-app');

const box = (id: string, role: string, shared = false): Mailbox => ({
  id: shared ? `team:${id}` : id, originalId: id, name: role, role, accountId: shared ? 'team' : 'own', isShared: shared,
  sortOrder: 0, totalEmails: 1, unreadEmails: 0, totalThreads: 1, unreadThreads: 0, isSubscribed: true,
  myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true },
} as unknown as Mailbox);
const boxes = [box('a', 'inbox'), box('b', 'trash'), box('a', 'inbox', true), box('b', 'trash', true)];
const message = (subject: string): Email => ({
  id: 'm1', threadId: `t-${subject}`, subject, receivedAt: '2026-11-11T10:00:00Z', keywords: { $seen: true }, mailboxIds: { b: true },
  from: [{ email: 'sam@example.org' }], to: [{ email: 'me@example.org' }],
  bodyValues: { '1': { value: subject } }, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }],
  attachments: [], size: 10,
} as unknown as Email);
let destroyed: unknown[][];
beforeEach(() => {
  destroyed = [];
  history.replaceState(null, '');
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no network')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  const ok = () => vi.fn().mockResolvedValue(undefined);
  const client = {
    getAccountId: () => 'own', getUsername: () => 'me@example.org', getServerUrl: () => 'https://x.example',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null, getSharedAccounts: () => [],
    getMailboxes: vi.fn().mockResolvedValue(boxes), getEmails: vi.fn().mockResolvedValue({ emails: [message('team message')], hasMore: false, total: 1 }),
    getEmail: vi.fn().mockResolvedValue(null), getThreadEmails: vi.fn().mockResolvedValue([]), getThread: vi.fn().mockResolvedValue(null),
    moveToTrash: ok(), toggleStar: ok(), markAsRead: ok(), moveEmail: ok(), batchUpdateKeywords: ok(), batchDeleteEmails: ok(),
    getEmailPlaces: placesAsShown,
    deleteEmail: vi.fn(async (...args: unknown[]) => { destroyed.push(args); }),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'me', identities: [],
    getClientForAccount: (id: string) => (id === 'me' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['me', client]]) as never,
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, mailLayout: 'split', deleteAction: 'trash', markAsReadDelay: -1 } as never);
  const open = message('own message');
  useEmailStore.setState({
    emails: [open], selectedEmail: open, selectedMailbox: 'b', selectedKeyword: null, mailboxes: boxes, viewingAccountId: null, accountMailboxes: {},
    isUnifiedView: false, unifiedRole: null, isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', selectedEmailKeys: new Set(), processingReadStatus: new Set(),
    threadEmailsCache: new Map(), expandedThreadIds: new Set(),
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
  } as never);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const question = () => [...document.querySelectorAll('button')].find((b) => /delete_forever/.test(b.textContent ?? ''));
/** Asks for the open message, does `meanwhile`, and says yes if the question is still there. `first`: before asking. */
async function answer(meanwhile: () => void | Promise<void>, first = () => {}) {
  render(<MailApp />);
  await act(async () => { first(); });
  await screen.findByText('reader', {}, { timeout: 8000 });
  await act(async () => { void (reader.props?.onDelete as () => void)(); });
  await waitFor(() => expect(question()).toBeDefined());
  await act(async () => { await meanwhile(); });
  const asking = question();
  await act(async () => { asking?.click(); });
  return !!asking;
}

describe('"Delete forever?" about the open message', () => {
  it('destroys it on a yes', async () => {
    expect(await answer(() => {})).toBe(true);
    await waitFor(() => expect(destroyed).toEqual([['m1', undefined]]));
  });

  it('is gone, and destroys nothing, once a folder of another account is open', async () => {
    expect(await answer(() => {
      useEmailStore.getState().selectMailbox('team:b');
      useEmailStore.setState({ emails: [message('team message')] } as never);
    })).toBe(false);
    expect(destroyed).toEqual([]);
  });

  it('is gone, and destroys nothing, after the browser\'s Back to a folder of another account', async () => {
    const open = useEmailStore.getState().selectedEmail;
    useEmailStore.setState({ selectedMailbox: 'team:b', emails: [message('team message')], selectedEmail: null } as never);
    expect(await answer(async () => {
      history.back();
      await vi.waitFor(() => expect(useEmailStore.getState().selectedMailbox).toBe('team:b'));
      useEmailStore.setState({ emails: [message('team message')] } as never);
    }, () => {
      useEmailStore.getState().selectMailbox('b');
      useEmailStore.setState({ emails: [open], selectedEmail: open } as never);
    })).toBe(false);
    expect(destroyed).toEqual([]);
  });
});
