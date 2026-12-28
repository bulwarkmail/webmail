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
import { emailKeyFor } from '@/lib/thread-utils';
import { clearAllHooks } from '@/lib/plugin-hooks';

const device = vi.hoisted(() => ({ mobile: false }));

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
vi.mock('@/components/email/email-viewer', () => ({ EmailViewer: () => <div>reader</div> }));
vi.mock('@/components/email/email-composer', () => ({ EmailComposer: () => null }));
vi.mock('@/components/layout/sidebar', () => ({ Sidebar: ({ onMailboxSelect }: { onMailboxSelect?: (id: string) => void }) => <button onClick={() => onMailboxSelect?.('a')}>Inbox folder</button> }));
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
  useDeviceDetection: () => ({ isMobile: device.mobile, isTablet: false, isDesktop: !device.mobile }),
  useMediaQuery: () => false,
  useIsDesktop: () => true,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));
vi.mock('@/components/email/email-list', () => ({ EmailList: ({ onOpenAttachment }: { onOpenAttachment?: (email: unknown, attachment: unknown) => void }) => (
  <button onClick={() => onOpenAttachment?.({ id: 'm1', threadId: 't1', keywords: {}, mailboxIds: { a: true } }, { blobId: 'b1', name: 'statement.txt', type: 'text/plain', size: 4 })}>message list</button>
) }));

const { MailApp } = await import('../mail-app');

function mailbox(id: string, role: string, accountId: string): Mailbox {
  return {
    id, originalId: id, name: role, role, accountId, isShared: false,
    sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0, isSubscribed: true,
  } as Mailbox;
}

const folders = [mailbox('a', 'inbox', 'cf')];

const message = {
  id: 'eaaaaab', threadId: 'c', subject: 'Statement', receivedAt: '2026-10-26T10:00:00Z',
  keywords: { $seen: true }, mailboxIds: { a: true }, bodyValues: {},
} as unknown as Email;

let client: Record<string, unknown>;
const getEmail = vi.fn(async () => ({ ...message }));

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  client = {
    getAccountId: () => 'cf', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getMailboxes: vi.fn().mockResolvedValue(folders),
    getEmail,
    fetchBlob: vi.fn(async () => new Blob(['text'])),
    getSharedAccounts: () => [],
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, mailLayout: 'split', archiveMode: 'single', deleteAction: 'trash' } as never);
  useEmailStore.setState({
    emails: [], selectedEmail: null, selectedMailbox: 'a', selectedKeyword: null, mailboxes: folders,
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    selectedEmailKeys: new Set(),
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

async function openStatement() {
  render(<MailApp />);
  fireEvent.click(await screen.findByText('message list', {}, { timeout: 5000 }));
}

describe('an attachment opened on the mail page', () => {
  beforeEach(() => { device.mobile = false; });

  for (const mailLayout of ['split', 'horizontal', 'wide', 'focus']) {
    it(`fills the mail area in the ${mailLayout} layout, with the folders still there to use`, async () => {
      useSettingsStore.setState({ mailLayout } as never);
      await openStatement();
      const region = await screen.findByRole('region', { name: 'statement.txt' }, { timeout: 5000 });
      expect(region.closest('main')).not.toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.getByText('Inbox folder').closest('[inert]')).toBeNull();
      expect(screen.getByText('message list').closest('[inert]')).not.toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'close_preview' }));
      await waitFor(() => expect(screen.queryByRole('region', { name: 'statement.txt' })).toBeNull());
      expect(screen.getByText('message list').closest('[inert]')).toBeNull();
    });
  }

  it('makes way when the folder it was opened in is picked again', async () => {
    await openStatement();
    await screen.findByRole('region', { name: 'statement.txt' }, { timeout: 5000 });
    fireEvent.click(screen.getByText('Inbox folder'));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'statement.txt' })).toBeNull());
  });

  it('makes way for another message and for a search', async () => {
    await openStatement();
    await screen.findByRole('region', { name: 'statement.txt' }, { timeout: 5000 });
    act(() => { useEmailStore.setState({ searchQuery: 'invoice' } as never); });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'statement.txt' })).toBeNull());
    fireEvent.click(screen.getByText('message list'));
    await screen.findByRole('region', { name: 'statement.txt' }, { timeout: 5000 });
    act(() => { useEmailStore.setState({ selectedEmail: { ...message } } as never); });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'statement.txt' })).toBeNull());
  });

  it('stays when the message picked before it finishes loading', async () => {
    const next = { ...message, id: 'm1', threadId: 't1', subject: 'Next' } as Email;
    useEmailStore.setState({ selectedEmail: { ...message }, opening: { email: next, over: emailKeyFor(message) } } as never);
    await openStatement();
    const region = await screen.findByRole('region', { name: 'statement.txt' }, { timeout: 5000 });
    act(() => { useEmailStore.setState({ selectedEmail: next, opening: null } as never); });
    expect(screen.getByRole('region', { name: 'statement.txt' })).toBe(region);
  });

  it.each([
    ['a search that only sets a filter', () => useEmailStore.setState({ searchFilters: { ...DEFAULT_SEARCH_FILTERS, isStarred: true } } as never)],
    ['another account, whose folder has the same id', () => useAuthStore.setState({ activeAccountId: 'login-b' } as never)],
  ])('makes way for %s', async (_, change) => {
    await openStatement();
    await screen.findByRole('region', { name: 'statement.txt' }, { timeout: 5000 });
    act(() => { change(); });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'statement.txt' })).toBeNull());
  });

  it('keeps the file where it opened when the window gets wider', async () => {
    device.mobile = true;
    await openStatement();
    const dialog = await screen.findByRole('dialog', { name: 'statement.txt' }, { timeout: 5000 });
    device.mobile = false;
    act(() => { useSettingsStore.setState({ density: 'compact' } as never); useEmailStore.setState({ quota: null, emails: [] } as never); });
    expect(screen.getByRole('dialog', { name: 'statement.txt' })).toBe(dialog);
    expect(screen.queryByRole('region', { name: 'statement.txt' })).toBeNull();
  });

  it('still takes the whole screen on a phone', async () => {
    device.mobile = true;
    await openStatement();
    expect(await screen.findByRole('dialog', { name: 'statement.txt' }, { timeout: 5000 })).toHaveAttribute('aria-modal', 'true');
  });
});
