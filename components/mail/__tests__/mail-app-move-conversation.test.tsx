import React, { Suspense, lazy } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

// "Move conversation to…" in the reader's More menu moves every message of
// the open conversation the list holds to the folder picked in the Move
// dialog, as ticking its row and Move do: one batch, its toast, and Undo.

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ onMoveConversation }: { onMoveConversation?: () => void }) => (
    <div>
      <span>stub viewer</span>
      {onMoveConversation && <button onClick={() => onMoveConversation()}>stub move conversation</button>}
    </div>
  ),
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
    id, name: role, role, sortOrder: 0, totalEmails: 1, unreadEmails: 1, totalThreads: 1, unreadThreads: 1, isSubscribed: true,
  } as Mailbox;
}
const family = { ...mailbox('family', ''), name: 'Family', role: undefined, myRights: { mayAddItems: true } } as Mailbox;
const folders = [mailbox('inbox', 'inbox'), mailbox('trash', 'trash'), family];
const message = (id: string, threadId: string, at: string) => ({
  id, threadId, subject: 'Plans', receivedAt: at, keywords: { $seen: true }, mailboxIds: { inbox: true },
} as unknown as Email);
const first = message('m1', 't1', '2026-10-26T10:00:00Z');
const reply = message('m2', 't1', '2026-10-26T11:00:00Z');
const latest = message('m3', 't1', '2026-10-26T12:00:00Z');
const other = message('o1', 't2', '2026-10-26T09:00:00Z');

let client: Record<string, ReturnType<typeof vi.fn> | (() => unknown)>;

function setup(emails: Email[], open: Email) {
  useEmailStore.setState({ emails, selectedEmail: open } as never);
  render(<MailApp />);
}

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
    // The reader reads the body of a message selected without one: the listed row, as this server has it.
    getEmail: vi.fn(async (id: string) => { const listed = useEmailStore.getState().emails.find((e) => e.id === id); return listed ? { ...listed, bodyValues: {} } : null; }),
    moveToTrash: vi.fn().mockResolvedValue(undefined),
    batchMoveEmails: vi.fn().mockResolvedValue(undefined),
    batchDeleteEmails: vi.fn().mockResolvedValue(undefined),
    restoreEmails: vi.fn().mockResolvedValue(undefined),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({
    enableUnifiedMailbox: false, mailLayout: 'split', interfaceLayout: 'default', disableThreading: false,
    permanentlyDeleteJunk: false, deleteAction: 'trash', confirmDelete: false, confirmBulkDelete: false,
  } as never);
  useEmailStore.setState({
    selectedMailbox: 'inbox', selectedKeyword: null, mailboxes: folders,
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const calls = (fn: unknown) => (fn as ReturnType<typeof vi.fn>).mock.calls;

describe('Move conversation in the reader', () => {
  it('moves every message of the conversation in the list to the folder picked, in one batch, and Undo puts them back', async () => {
    setup([latest, reply, first, other], latest);
    fireEvent.click(await screen.findByText('stub move conversation', {}, { timeout: 5000 }));
    const dialog = await screen.findByTestId('move-dialog');
    fireEvent.click(await within(dialog).findByText('Family'));
    await waitFor(() => expect(client.batchMoveEmails).toHaveBeenCalledTimes(1));
    const [ids, to] = calls(client.batchMoveEmails)[0];
    expect([...ids].sort()).toEqual(['m1', 'm2', 'm3']);
    expect(to).toBe('family');
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['o1']);

    const title = 'mail_p2_list.conversations_moved_to';
    await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.title === title)).toBe(true));
    useToastStore.getState().toasts.find((t) => t.title === title)!.action!.onClick();
    await waitFor(() => expect(client.restoreEmails).toHaveBeenCalled());
    const restored = calls(client.restoreEmails).flatMap((call) => (call[0] as { id: string }[]).map((e) => e.id));
    expect(restored.sort()).toEqual(['m1', 'm2', 'm3']);
  });

  // The batch move left the open message selected: on the folder's last
  // conversation the reader kept it beside "This mailbox is empty".
  it('closes the reader when it held the last conversation of the folder, and Undo opens it again', async () => {
    setup([latest, reply, first], latest);
    fireEvent.click(await screen.findByText('stub move conversation', {}, { timeout: 5000 }));
    const dialog = await screen.findByTestId('move-dialog');
    fireEvent.click(await within(dialog).findByText('Family'));
    await waitFor(() => expect(client.batchMoveEmails).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(useEmailStore.getState().selectedEmail).toBeNull());
    expect(useEmailStore.getState().emails).toEqual([]);

    // Undo puts the messages back; the list's refresh brings the rows, then the reader opens the one that was open.
    client.getEmail = vi.fn(async (id: string) => ({ ...[latest, reply, first].find((e) => e.id === id)!, bodyValues: {} }));
    useEmailStore.setState({
      refreshCurrentMailbox: vi.fn(async () => { useEmailStore.setState({ emails: [latest, reply, first] } as never); }),
    } as never);
    const title = 'mail_p2_list.conversations_moved_to';
    await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.title === title)).toBe(true));
    useToastStore.getState().toasts.find((t) => t.title === title)!.action!.onClick();
    await waitFor(() => expect(client.restoreEmails).toHaveBeenCalled());
    await waitFor(() => expect(useEmailStore.getState().selectedEmail?.id).toBe('m3'));
  });

  it('moves nothing when the dialog is closed, and leaves the ticked rows as they were', async () => {
    useEmailStore.setState({ selectedEmailKeys: new Set(['o1']) } as never);
    setup([latest, reply, first, other], latest);
    fireEvent.click(await screen.findByText('stub move conversation', {}, { timeout: 5000 }));
    const dialog = await screen.findByTestId('move-dialog');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('move-dialog')).toBeNull());
    expect(client.batchMoveEmails).not.toHaveBeenCalled();
    expect([...useEmailStore.getState().selectedEmailKeys]).toEqual(['o1']);
  });

  it('is not offered for a conversation of one message in the list', async () => {
    setup([latest, other], latest);
    await screen.findByText('stub viewer', {}, { timeout: 5000 });
    expect(screen.queryByText('stub move conversation')).toBeNull();
  });

  it('is not offered with "Show emails as individual messages"', async () => {
    useSettingsStore.setState({ disableThreading: true } as never);
    setup([latest, reply, first], latest);
    await screen.findByText('stub viewer', {}, { timeout: 5000 });
    expect(screen.queryByText('stub move conversation')).toBeNull();
  });
});
