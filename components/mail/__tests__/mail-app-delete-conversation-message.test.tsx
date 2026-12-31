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
import { forgetEmailPrefetches } from '@/lib/email-prefetch';

// #2124: Delete in one message's ⋮ in the reader's conversation deletes that
// message alone, keeps the rest of the conversation on screen, and Undo
// brings it back.

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
type ViewerProps = {
  email?: { id: string } | null;
  mvConversation?: Email[];
  onDeleteConversationEmail?: (email: Email, source: { client: unknown; clientAccountId?: string }) => void;
};
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ email, mvConversation, onDeleteConversationEmail }: ViewerProps) => (
    <div>
      <div data-testid="reader">{email?.id ?? '-'}: {mvConversation ? mvConversation.map((e) => e.id).join(',') : 'alone'}</div>
      {onDeleteConversationEmail && mvConversation?.map((e) => (
        <button
          key={e.id}
          onClick={() => onDeleteConversationEmail(e, { client: useAuthStore.getState().client, clientAccountId: 'login-a' })}
        >
          delete {e.id}
        </button>
      ))}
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
    id, name: role, role, sortOrder: 0, totalEmails: 2, unreadEmails: 0, totalThreads: 2, unreadThreads: 0, isSubscribed: true,
  } as Mailbox;
}
const folders = [mailbox('inbox', 'inbox'), mailbox('sent', 'sent'), mailbox('trash', 'trash')];
const message = (id: string, minute: number, mailboxIds: Record<string, boolean>) => ({
  id, threadId: 't1', subject: 'Plans', receivedAt: new Date(Date.UTC(2026, 9, 31, 10, minute)).toISOString(),
  keywords: { $seen: true }, mailboxIds,
}) as unknown as Email;
// The conversation: my reply in Sent (not listed), then two messages in the Inbox.
const sentReply = message('m0', 0, { sent: true });
const middle = message('m1', 10, { inbox: true });
const latest = message('m2', 20, { inbox: true });
const other = { ...message('o1', 5, { inbox: true }), threadId: 't2', subject: 'Other' } as Email;
// Where the server has each message now.
let serverFolders: Map<string, Record<string, boolean>>;

let client: Record<string, ReturnType<typeof vi.fn> | (() => unknown)>;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  forgetEmailPrefetches();
  serverFolders = new Map([sentReply, middle, latest, other].map((e) => [e.id, e.mailboxIds]));
  const onServer = (e: Email) => ({ ...e, mailboxIds: serverFolders.get(e.id)! });
  client = {
    getAccountId: () => 'acc', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getMailboxes: vi.fn().mockResolvedValue(folders),
    getThread: vi.fn(async (threadId: string) => ({ id: threadId, emailIds: threadId === 't1' ? ['m0', 'm1', 'm2'] : ['o1'] })),
    getSomeEmails: vi.fn(async (ids: string[]) => [sentReply, middle, latest, other].filter((e) => ids.includes(e.id)).map(onServer)),
    getEmail: vi.fn(async (id: string) => ({ ...onServer([sentReply, middle, latest, other].find((e) => e.id === id)!), bodyValues: {} })),
    moveToTrash: vi.fn(async (id: string) => { serverFolders.set(id, { trash: true }); }),
    deleteEmail: vi.fn().mockResolvedValue(undefined),
    getEmailPlace: vi.fn(async (id: string) => Object.fromEntries(Object.keys(serverFolders.get(id)!).map((folder) => [folder, folder]))),
    restoreEmails: vi.fn(async (points: { id: string; mailboxIds: Record<string, boolean> }[]) => {
      for (const point of points) serverFolders.set(point.id, point.mailboxIds);
    }),
    markAsRead: vi.fn().mockResolvedValue(undefined),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({
    enableUnifiedMailbox: false, interfaceLayout: 'default', mailLayout: 'split', disableThreading: false,
    showConversationInReader: true, deleteAction: 'trash', permanentlyDeleteJunk: false,
    confirmDelete: false, confirmBulkDelete: false, returnToListAfterAction: true,
  } as never);
  useEmailStore.setState({
    emails: [latest, middle, other], selectedEmail: { ...latest, bodyValues: {} }, selectedMailbox: 'inbox', selectedKeyword: null,
    mailboxes: folders, viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    selectedEmailKeys: new Set(), unreadSection: null,
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
    fetchEmailContent: vi.fn(async (_client: unknown, id: string) => {
      const email = { ...[sentReply, middle, latest].find((e) => e.id === id)!, bodyValues: {} };
      useEmailStore.setState({ selectedEmail: email } as never);
      return email;
    }),
  } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const calls = (fn: unknown) => (fn as ReturnType<typeof vi.fn>).mock.calls;
const reader = () => screen.getByTestId('reader');
const undoLast = () => {
  const toast = useToastStore.getState().toasts.find((t) => t.title === 'mail_list_extra.moved_to_trash');
  expect(toast?.action).toBeDefined();
  toast!.action!.onClick();
};

describe('Delete in a conversation message\'s menu (#2124)', () => {
  it('moves only that message to Trash, keeps the rest of the conversation open, and Undo brings it back', async () => {
    render(<MailApp />);
    await waitFor(() => expect(reader()).toHaveTextContent('m2: m0,m1,m2'), { timeout: 5000 });

    fireEvent.click(screen.getByText('delete m1'));
    await waitFor(() => expect(client.moveToTrash).toHaveBeenCalledTimes(1));
    expect(calls(client.moveToTrash)[0].slice(0, 2)).toEqual(['m1', 'trash']);
    expect(client.deleteEmail).not.toHaveBeenCalled();
    await waitFor(() => expect(reader()).toHaveTextContent('m2: m0,m2'));
    expect(useEmailStore.getState().selectedEmail?.id).toBe('m2');
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['m2', 'o1']);

    await waitFor(() => undoLast());
    await waitFor(() => expect(client.restoreEmails).toHaveBeenCalled());
    expect(calls(client.restoreEmails).flatMap((call) => (call[0] as { id: string }[]).map((p) => p.id))).toEqual(['m1']);
    await waitFor(() => expect(reader()).toHaveTextContent('m2: m0,m1,m2'));
  });

  // Browsing Trash, a message in Trash and the Inbox: it leaves Trash and
  // stays in the Inbox, so the menu asks no "forever" question and updates
  // Trash's folder counter immediately (#2174).
  it('takes a message in Trash and the Inbox out of Trash, without the forever question, and updates counters (#2174)', async () => {
    serverFolders.set('m1', { trash: true, inbox: true });
    client.removeEmailsFromMailbox = vi.fn().mockResolvedValue(undefined);
    useEmailStore.setState({ selectedMailbox: 'trash' } as never);
    render(<MailApp />);
    await waitFor(() => expect(reader()).toHaveTextContent('m2: m0,m1,m2'), { timeout: 5000 });
    expect(useEmailStore.getState().mailboxes.find((m) => m.id === 'trash')?.totalEmails).toBe(2);
    fireEvent.click(screen.getByText('delete m1'));
    await waitFor(() => expect(client.removeEmailsFromMailbox).toHaveBeenCalledTimes(1));
    expect(calls(client.removeEmailsFromMailbox)[0].slice(0, 2)).toEqual([['m1'], 'trash']);
    expect(screen.queryByText('remove_questions.delete_forever_title')).toBeNull();
    expect(client.deleteEmail).not.toHaveBeenCalled();
    expect(client.moveToTrash).not.toHaveBeenCalled();
    expect(useEmailStore.getState().mailboxes.find((m) => m.id === 'trash')?.totalEmails).toBe(1);
    expect(useEmailStore.getState().mailboxes.find((m) => m.id === 'inbox')?.totalEmails).toBe(2);
  });

  it('deletes a message the list doesn\'t hold, in its own folder', async () => {
    render(<MailApp />);
    await waitFor(() => expect(reader()).toHaveTextContent('m2: m0,m1,m2'), { timeout: 5000 });
    fireEvent.click(screen.getByText('delete m0'));
    await waitFor(() => expect(client.moveToTrash).toHaveBeenCalledTimes(1));
    expect(calls(client.moveToTrash)[0].slice(0, 2)).toEqual(['m0', 'trash']);
    await waitFor(() => expect(reader()).toHaveTextContent('m2: m1,m2'));
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['m2', 'm1', 'o1']);
  });

  it('opens the message next to the open one when that is deleted, and Undo opens it again', async () => {
    render(<MailApp />);
    await waitFor(() => expect(reader()).toHaveTextContent('m2: m0,m1,m2'), { timeout: 5000 });
    fireEvent.click(screen.getByText('delete m2'));
    await waitFor(() => expect(client.moveToTrash).toHaveBeenCalledTimes(1));
    expect(calls(client.moveToTrash)[0].slice(0, 2)).toEqual(['m2', 'trash']);
    // Still the same conversation, without the deleted message.
    await waitFor(() => expect(reader()).toHaveTextContent('m1: m0,m1'));
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['m1', 'o1']);

    await waitFor(() => undoLast());
    await waitFor(() => expect(client.restoreEmails).toHaveBeenCalled());
    await waitFor(() => expect(reader()).toHaveTextContent('m2: m0,m1,m2'));
  });

  it('keeps a message deleted to Trash out of its conversation when it is opened again', async () => {
    serverFolders.set('m1', { trash: true });
    render(<MailApp />);
    await waitFor(() => expect(reader()).toHaveTextContent('m2: m0,m2'), { timeout: 5000 });
  });

  it('leaves a conversation message where it is when it leaves Trash during confirmation, and the next Delete moves it to Trash', async () => {
    const trashMiddle = { ...middle, mailboxIds: { trash: true } } as Email;
    const trashLatest = { ...latest, mailboxIds: { trash: true } } as Email;
    serverFolders.set('m1', { trash: true });
    serverFolders.set('m2', { trash: true });
    useEmailStore.setState({
      emails: [trashLatest, trashMiddle, other],
      selectedEmail: { ...trashLatest, bodyValues: {} },
      selectedMailbox: 'trash',
    } as never);
    render(<MailApp />);
    await waitFor(() => expect(reader()).toHaveTextContent('m2: m0,m1,m2'), { timeout: 5000 });

    fireEvent.click(screen.getByText('delete m1'));
    await screen.findByText('remove_questions.delete_forever_title');

    // Moved back to Inbox while "Delete forever?" is open.
    const inboxMiddle = { ...middle, mailboxIds: { inbox: true } } as Email;
    serverFolders.set('m1', { inbox: true });
    act(() => { useEmailStore.setState({ emails: [trashLatest, inboxMiddle, other] } as never); });

    fireEvent.click(await screen.findByText('reader_actions.delete_forever', { selector: 'button' }));
    await waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.title)).toEqual(['pwaWindows.message_moved']));
    expect(client.moveToTrash).not.toHaveBeenCalled();
    expect(client.deleteEmail).not.toHaveBeenCalled();
    expect(reader()).toHaveTextContent('m2: m0,m1,m2');

    // The conversation shows it in the Inbox now.
    fireEvent.click(screen.getByText('delete m1'));
    await waitFor(() => expect(client.moveToTrash).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('remove_questions.delete_forever_title')).toBeNull();
    expect(client.deleteEmail).not.toHaveBeenCalled();
    expect(calls(client.moveToTrash)[0].slice(0, 2)).toEqual(['m1', 'trash']);
    expect(useToastStore.getState().toasts.some((t) => t.title === 'mail_list_extra.moved_to_trash')).toBe(true);
  });

  it('does not permanently destroy a Junk+Inbox conversation message whose Inbox copy vanishes during a non-forever confirmation', async () => {
    const junkFolders = [...folders, mailbox('junk', 'junk')];
    const dualMiddle = { ...middle, mailboxIds: { junk: true, inbox: true } } as Email;
    serverFolders.set('m1', { junk: true, inbox: true });
    client.removeEmailsFromMailbox = vi.fn().mockResolvedValue(undefined);
    (client.getMailboxes as ReturnType<typeof vi.fn>).mockResolvedValue(junkFolders);
    useSettingsStore.setState({ permanentlyDeleteJunk: true, confirmDelete: true } as never);
    useEmailStore.setState({
      mailboxes: junkFolders,
      emails: [latest, dualMiddle, other],
      selectedMailbox: 'junk',
    } as never);
    render(<MailApp />);
    await waitFor(() => expect(reader()).toHaveTextContent('m2: m0,m1,m2'), { timeout: 5000 });

    fireEvent.click(screen.getByText('delete m1'));
    // Confirmation asks to remove from Junk, NOT delete forever.
    await screen.findByText('leave_title');
    expect(screen.queryByText('remove_questions.delete_forever_title')).toBeNull();

    // Inbox copy is removed while confirmation is open: message is now only in Junk.
    const junkOnly = { ...middle, mailboxIds: { junk: true } } as Email;
    serverFolders.set('m1', { junk: true });
    act(() => { useEmailStore.setState({ emails: [latest, junkOnly, other] } as never); });

    fireEvent.click(await screen.findByText('remove', { selector: 'button' }));
    await waitFor(() => expect(client.moveToTrash).toHaveBeenCalledTimes(1));
    expect(client.deleteEmail).not.toHaveBeenCalled();
  });
});
