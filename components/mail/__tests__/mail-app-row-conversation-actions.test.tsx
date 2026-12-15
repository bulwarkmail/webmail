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


vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
vi.mock('@/components/email/email-viewer', () => ({ EmailViewer: () => <div>stub viewer</div> }));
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
type RowProps = {
  emails: Email[];
  onDelete?: (email: Email, conversation?: Email[]) => void;
  onMoveToMailbox?: (id: string, mailboxId: string, key?: string, conversation?: Email[]) => void;
};
// The row of conversation t1, as its menu, hover buttons and swipe hand it over.
vi.mock('@/components/email/email-list', () => ({
  EmailList: ({ emails, onDelete, onMoveToMailbox }: RowProps) => {
    const members = emails.filter((e) => e.threadId === 't1');
    const newest = members[0];
    return (
      <div>
        <button onClick={() => onDelete?.(newest, members)}>stub row delete</button>
        <button onClick={() => onMoveToMailbox?.(newest.id, 'archive', undefined, members)}>stub row move</button>
        <button onClick={() => onDelete?.(newest)}>stub message delete</button>
      </div>
    );
  },
}));

const { MailApp } = await import('../mail-app');

function mailbox(id: string, role: string): Mailbox {
  return {
    id, name: role, role, sortOrder: 0, totalEmails: 1, unreadEmails: 1, totalThreads: 1, unreadThreads: 1, isSubscribed: true,
  } as Mailbox;
}
const folders = [mailbox('inbox', 'inbox'), mailbox('sent', 'sent'), mailbox('archive', 'archive'), mailbox('trash', 'trash')];
const message = (id: string, threadId: string, at: string) => ({
  id, threadId, subject: 'Plans', receivedAt: at, keywords: { $seen: true }, mailboxIds: { inbox: true },
} as unknown as Email);
const first = message('m1', 't1', '2026-10-26T10:00:00Z');
const reply = message('m2', 't1', '2026-10-26T11:00:00Z');
const latest = message('m3', 't1', '2026-10-26T12:00:00Z');
const other = message('o1', 't2', '2026-10-26T09:00:00Z');

let client: Record<string, ReturnType<typeof vi.fn> | (() => unknown)>;

function setup(emails: Email[], open: Email | null) {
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
    // The app's defaults: no question before a delete, the batch question before a bulk one.
    permanentlyDeleteJunk: false, deleteAction: 'trash', confirmDelete: false, confirmBulkDelete: true,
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

// A search lists a conversation's messages wherever they are, one row per
// conversation. Delete and Move on that row act on every message it stands
// for, as ticking it and Delete do, and as on a folder's conversation row:
// they moved only the newest message, and the row counted down (5, 4, 3).
const inSent = { ...reply, mailboxIds: { sent: true } } as Email;

describe('Delete and Move on a conversation row of search results', () => {
  it('moves every message of the row to Trash in one batch, with Undo', async () => {
    useEmailStore.setState({ searchQuery: 'plans' } as never);
    setup([latest, inSent, first, other], null);
    fireEvent.click(await screen.findByText('stub row delete', {}, { timeout: 5000 }));
    await waitFor(() => expect(client.batchMoveEmails).toHaveBeenCalledTimes(1));
    const [ids, to] = calls(client.batchMoveEmails)[0];
    expect([...ids].sort()).toEqual(['m1', 'm2', 'm3']);
    expect(to).toBe('trash');
    expect(client.moveToTrash).not.toHaveBeenCalled();
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['o1']);
    const title = 'mail_p2_list.conversations_to_trash';
    await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.title === title)).toBe(true));
  });

  it('moves every message of the row to the picked folder', async () => {
    // The search runs again after a move; here it finds what is left.
    useEmailStore.setState({ searchQuery: 'plans', refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined) } as never);
    setup([latest, inSent, first, other], null);
    fireEvent.click(await screen.findByText('stub row move', {}, { timeout: 5000 }));
    await waitFor(() => expect(client.batchMoveEmails).toHaveBeenCalledTimes(1));
    const [ids, to] = calls(client.batchMoveEmails)[0];
    expect([...ids].sort()).toEqual(['m1', 'm2', 'm3']);
    expect(to).toBe('archive');
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['o1']);
  });

  it('deletes one message when the row is one message', async () => {
    useEmailStore.setState({ searchQuery: 'plans' } as never);
    setup([latest, inSent, first, other], null);
    fireEvent.click(await screen.findByText('stub message delete', {}, { timeout: 5000 }));
    await waitFor(() => expect(client.moveToTrash).toHaveBeenCalledTimes(1));
    expect(calls(client.moveToTrash)[0][0]).toBe('m3');
    expect(client.batchMoveEmails).not.toHaveBeenCalled();
  });

  // One row is one item: never the batch question ("Delete these emails?
  // ... 3 emails"), which counted emails while the toast counted one
  // conversation.
  it('asks no batch question, with the default settings', async () => {
    setup([latest, inSent, first, other], null);
    fireEvent.click(await screen.findByText('stub row delete', {}, { timeout: 5000 }));
    await waitFor(() => expect(client.batchMoveEmails).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('asks about the conversation under "Confirm before deleting"', async () => {
    useSettingsStore.setState({ confirmDelete: true } as never);
    setup([latest, inSent, first, other], null);
    fireEvent.click(await screen.findByText('stub row delete', {}, { timeout: 5000 }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('delete_conversation_title');
    expect(dialog).not.toHaveTextContent('delete_confirm_title');
  });

  it('asks about the conversation before deleting it for good in Trash', async () => {
    const inTrash = [latest, reply].map((e) => ({ ...e, mailboxIds: { trash: true } }) as Email);
    useEmailStore.setState({ selectedMailbox: 'trash' } as never);
    setup(inTrash, null);
    fireEvent.click(await screen.findByText('stub row delete', {}, { timeout: 5000 }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('remove_questions.delete_conversation_forever_title');
    expect(dialog).not.toHaveTextContent('delete_forever_batch_title');
  });

  // A row's own action leaves the other ticked rows ticked, as deleting or
  // moving a single message does.
  it.each(['stub row delete', 'stub row move'])('keeps other rows ticked after %s', async (button) => {
    useEmailStore.setState({ searchQuery: 'plans', selectedEmailKeys: new Set(['o1']), refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined) } as never);
    setup([latest, inSent, first, other], null);
    fireEvent.click(await screen.findByText(button, {}, { timeout: 5000 }));
    await waitFor(() => expect(client.batchMoveEmails).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['o1']));
    expect([...useEmailStore.getState().selectedEmailKeys]).toEqual(['o1']);
  });

  // A shared folder where only some messages may be deleted: the server
  // moves the others and names the refused one. The list kept rows that had
  // moved, said "trash folder missing" and offered no Undo.
  it('tells the truth when the server refuses part of it', async () => {
    client.batchMoveEmails = vi.fn(async () => {
      throw Object.assign(new Error('Failed to move emails: Forbidden'), { jmapFailedIds: ['m2'], jmapDescription: 'You may not delete this message.' });
    });
    useEmailStore.setState({ searchQuery: 'plans' } as never);
    setup([latest, reply, first, other], null);
    fireEvent.click(await screen.findByText('stub row delete', {}, { timeout: 5000 }));
    const title = 'notifications.some_not_deleted';
    await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.title === title)).toBe(true));
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['m2', 'o1']);
    const shown = useToastStore.getState().toasts.find((t) => t.title === title)!;
    // An error, with the server's words marked as its answer.
    expect(shown.type).toBe('error');
    expect(shown.message).toBe('notifications.server_said');
    expect(useToastStore.getState().toasts.some((t) => /trash folder missing/.test(`${t.title} ${t.message ?? ''}`))).toBe(false);
    shown.action!.onClick();
    await waitFor(() => expect(client.restoreEmails).toHaveBeenCalled());
    const restored = calls(client.restoreEmails).flatMap((call) => (call[0] as { id: string }[]).map((e) => e.id));
    expect(restored).toEqual(expect.arrayContaining(['m1', 'm3']));
  });

  // In Trash with the search looking in every folder, a row holds copies in
  // and out of Trash: only those in Trash are deleted for good, and the
  // question and the toast say how many of each.
  it('says what happens to each when the row holds messages in and out of Trash', async () => {
    useEmailStore.setState({ selectedMailbox: 'trash', searchQuery: 'plans', searchMailboxId: '' } as never);
    const inTrash = { ...reply, mailboxIds: { trash: true } } as Email;
    setup([latest, inTrash, first, other], null);
    fireEvent.click(await screen.findByText('stub row delete', {}, { timeout: 5000 }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent('remove_questions.delete_mixed_message');
    fireEvent.click(within(dialog).getByRole('button', { name: 'reader_actions.delete_forever' }));
    await waitFor(() => expect(client.batchDeleteEmails).toHaveBeenCalledTimes(1));
    expect(calls(client.batchDeleteEmails)[0][0]).toEqual(['m2']);
    await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.title === 'notifications.deleted_mixed')).toBe(true));
    const moved = calls(client.batchMoveEmails).flatMap((call) => call[0] as string[]);
    expect(moved.sort()).toEqual(['m1', 'm3']);
  });

  // A row's action never borrows the selection: the row's messages went in
  // as the ticked rows for as long as the question was open and the request
  // ran, the list header read "1 conversation selected", the split layout
  // swapped the reader for the selection pane, and ticks made meanwhile were
  // dropped.
  it('leaves the selection and the open message alone while its question is open', async () => {
    useSettingsStore.setState({ confirmDelete: true } as never);
    useEmailStore.setState({ selectedEmailKeys: new Set(['o1']) } as never);
    setup([latest, reply, first, other], other);
    fireEvent.click(await screen.findByText('stub row delete', {}, { timeout: 5000 }));
    await screen.findByRole('alertdialog');
    expect([...useEmailStore.getState().selectedEmailKeys]).toEqual(['o1']);
    expect(useEmailStore.getState().selectedEmail?.id).toBe('o1');
  });

  it('leaves the selection alone while a slow move runs, and keeps rows ticked meanwhile', async () => {
    let finish!: () => void;
    client.batchMoveEmails = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    useEmailStore.setState({ refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined) } as never);
    setup([latest, reply, first, other], other);
    fireEvent.click(await screen.findByText('stub row move', {}, { timeout: 5000 }));
    await waitFor(() => expect(client.batchMoveEmails).toHaveBeenCalledTimes(1));
    expect(useEmailStore.getState().selectedEmailKeys.size).toBe(0);
    expect(useEmailStore.getState().selectedEmail?.id).toBe('o1');
    useEmailStore.setState({ selectedEmailKeys: new Set(['o1']) } as never);
    finish();
    await waitFor(() => expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['o1']));
    expect([...useEmailStore.getState().selectedEmailKeys]).toEqual(['o1']);
  });

  it('closes the open message of the row once it is gone', async () => {
    setup([latest, reply, first, other], latest);
    fireEvent.click(await screen.findByText('stub row delete', {}, { timeout: 5000 }));
    await waitFor(() => expect(client.batchMoveEmails).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(useEmailStore.getState().selectedEmail?.id ?? null).not.toBe('m3'));
  });
});
