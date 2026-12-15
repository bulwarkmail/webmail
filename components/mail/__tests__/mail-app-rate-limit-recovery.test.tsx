import React, { Suspense, lazy } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
vi.mock('@/components/email/email-viewer', () => ({ EmailViewer: () => null }));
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
vi.mock('@/components/email/email-list', () => ({
  EmailList: ({ onRetry }: { onRetry?: () => void }) => (
    <button onClick={() => onRetry?.()}>stub retry list</button>
  ),
}));

const { MailApp } = await import('../mail-app');

function mailbox(id: string, role: string): Mailbox {
  return {
    id, name: role, role, sortOrder: 0, totalEmails: 1, unreadEmails: 1, totalThreads: 1, unreadThreads: 1, isSubscribed: true,
  } as Mailbox;
}
const folders = [mailbox('inbox', 'inbox'), mailbox('sent', 'sent')];
const sampleEmail = {
  id: 'm1', threadId: 't1', subject: 'Hello', receivedAt: '2026-10-26T10:00:00Z',
  keywords: {}, mailboxIds: { inbox: true },
} as unknown as Email;

let client: Record<string, ReturnType<typeof vi.fn> | (() => unknown)>;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  client = {
    getAccountId: () => 'acc', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getMailboxes: vi.fn().mockResolvedValue(folders),
    getEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, isRateLimited: true, rateLimitUntil: Date.now() + 40_000,
    client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, mailLayout: 'split' } as never);
  useEmailStore.setState({
    emails: [], selectedEmail: null, selectedMailbox: 'sent', selectedKeyword: null, mailboxes: folders,
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null, crossView: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    selectedEmailKeys: new Set(), error: 'Rate limited', listError: 'Rate limited',
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
    searchEmails: vi.fn().mockResolvedValue(undefined),
    advancedSearch: vi.fn().mockResolvedValue(undefined),
    fetchScheduledEmails: vi.fn().mockResolvedValue(undefined),
  } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('MailApp rate-limit recovery (#2104)', () => {
  it('reloads the open folder when a rate-limit pause ends after a normal load failure', () => {
    render(<MailApp />);
    const fetchEmails = useEmailStore.getState().fetchEmails as ReturnType<typeof vi.fn>;
    fetchEmails.mockClear();

    act(() => {
      useAuthStore.setState({ isRateLimited: false, rateLimitUntil: null });
    });

    expect(fetchEmails).toHaveBeenCalledWith(client, 'sent', undefined);
  });

  it('reloads in background when a rate-limit pause ends with existing rows visible', () => {
    useEmailStore.setState({ emails: [sampleEmail] } as never);
    render(<MailApp />);
    const fetchEmails = useEmailStore.getState().fetchEmails as ReturnType<typeof vi.fn>;
    fetchEmails.mockClear();

    act(() => {
      useAuthStore.setState({ isRateLimited: false, rateLimitUntil: null });
    });

    expect(fetchEmails).toHaveBeenCalledWith(client, 'sent', { background: true });
  });

  it('recovers initial mailboxes before reloading emails when initial mailbox fetch failed', async () => {
    let allowMailboxes = false;
    const fetchMailboxes = vi.fn().mockImplementation(async () => {
      if (allowMailboxes) {
        useEmailStore.setState({ mailboxes: folders, selectedMailbox: 'inbox' });
      }
    });
    useEmailStore.setState({ mailboxes: [], selectedMailbox: '', fetchMailboxes } as never);
    render(<MailApp />);
    const fetchEmails = useEmailStore.getState().fetchEmails as ReturnType<typeof vi.fn>;
    await waitFor(() => expect(fetchMailboxes).toHaveBeenCalled());
    fetchMailboxes.mockClear();
    fetchEmails.mockClear();
    allowMailboxes = true;

    act(() => {
      useAuthStore.setState({ isRateLimited: false, rateLimitUntil: null });
    });

    await waitFor(() => expect(fetchMailboxes).toHaveBeenCalledWith(client));
    await waitFor(() => expect(fetchEmails).toHaveBeenCalledWith(client, 'inbox', undefined));
  });

  it('does not trigger a rate-limit-end reload when switching to another client', () => {
    render(<MailApp />);
    const fetchEmails = useEmailStore.getState().fetchEmails as ReturnType<typeof vi.fn>;
    fetchEmails.mockClear();

    const otherClient = { ...client, getAccountId: () => 'acc-2' };
    act(() => {
      useAuthStore.setState({ client: otherClient as never, activeAccountId: 'login-b', isRateLimited: false, rateLimitUntil: null });
    });

    expect(fetchEmails).not.toHaveBeenCalledWith(otherClient, 'sent', undefined);
  });

  it('wires EmailList onRetry to reload the open folder', async () => {
    useAuthStore.setState({ isRateLimited: false, rateLimitUntil: null });
    render(<MailApp />);
    const fetchEmails = useEmailStore.getState().fetchEmails as ReturnType<typeof vi.fn>;
    fetchEmails.mockClear();

    fireEvent.click(await screen.findByRole('button', { name: 'stub retry list' }));
    expect(fetchEmails).toHaveBeenCalledWith(client, 'sent', undefined);
  });
});
