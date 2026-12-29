import { draftMethods } from '@/lib/__tests__/helpers/draft-methods';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useToastStore } from '@/stores/toast-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { mailOrigin, markOrigin } from '@/lib/mail-origin';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { stubAppStart } from './helpers/app-start';

// Actions on the open message act in its own login and account. Stalwart
// numbers every account's folders and messages alike (Inbox `a`, Deleted
// Items `b`, first message `eaaaaab`), so a folder or message picked from
// another account's list names something else there.

vi.mock('next/dynamic', async () => (await import('./helpers/mail-app-mocks')).lazyDynamic());
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ email, onArchive, onDelete, onReply, onSetTag }: { email?: { id: string }; onArchive?: () => void; onDelete?: () => void; onReply?: () => void; onSetTag?: (id: string, tag: string) => void }) => (
    <div>
      <button onClick={() => onArchive?.()}>stub archive</button>
      <button onClick={() => onDelete?.()}>stub delete</button>
      <button onClick={() => email && onSetTag?.(email.id, 'blue')}>stub tag</button>
      <button onClick={() => onReply?.()}>stub reply</button>
    </div>
  ),
}));
const sendOutcome = vi.hoisted(() => ({ current: null as Promise<unknown> | null }));
const composer = vi.hoisted(() => ({ receivedLogin: undefined as string | undefined }));
vi.mock('@/components/email/email-composer', () => ({
  EmailComposer: ({ onSend, onDiscardDraft, replyTo }: {
    replyTo?: { accountId?: string };
    onSend?: (data: unknown) => Promise<unknown>;
    onDiscardDraft?: (id: string, draft?: { accountId?: string; localAccountId?: string }) => void;
  }) => (
    <div ref={() => { composer.receivedLogin = replyTo?.accountId; }}>
      <button onClick={() => { void onSend?.({ to: ['c@example.org'], cc: [], bcc: [], subject: 'Re: GRP one', body: 'Hi' }); }}>
        stub send
      </button>
      {/* From an identity of login B, which has no client. */}
      <button onClick={() => { sendOutcome.current = onSend?.({ to: ['c@example.org'], cc: [], bcc: [], subject: 'Re: GRP one', body: 'Hi', identityId: 'b', fromEmail: 'b@example.org', localAccountId: 'login-b' }) ?? null; }}>
        stub send as b
      </button>
      {/* A draft login B saved in its own account `cg`. */}
      <button onClick={() => onDiscardDraft?.('maaaaad', { accountId: 'cg', localAccountId: 'login-b' })}>stub discard</button>
    </div>
  ),
}));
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
vi.mock('@/hooks/use-media-query', async () => (await import('./helpers/mail-app-mocks')).desktopScreen());
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));
vi.mock('@/components/email/email-list', () => ({ EmailList: () => <div>message list</div> }));

const { MailApp } = await import('../mail-app');

function mailbox(id: string, role: string | undefined, accountId: string, shared = false): Mailbox {
  return {
    id: shared ? `${accountId}:${id}` : id, originalId: id, name: role ?? id, role, accountId, isShared: shared,
    sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0, isSubscribed: true,
  } as Mailbox;
}

// The active login's folders: its own account `cf` and the group `ce`.
const folders = [
  mailbox('a', 'inbox', 'cf'), mailbox('b', 'trash', 'cf'), mailbox('i', 'archive', 'cf'),
  mailbox('a', 'inbox', 'ce', true), mailbox('b', 'trash', 'ce', true), mailbox('k', 'archive', 'ce', true),
];

// The group's message, opened in the Red tag view, which lists own and group
// messages together and stamps each with its login and account.
const groupMessage = {
  id: 'eaaaaab', threadId: 'c', subject: 'GRP one', receivedAt: '2026-10-26T10:00:00Z',
  keywords: { $seen: true, '$label:red': true }, mailboxIds: { 'ce:a': true },
  sourceClientAccountId: 'login-a', sourceAccountId: 'ce',
} as unknown as Email;

let client: Record<string, unknown>;
const moveToMailbox = vi.fn();
const moveThreadToMailbox = vi.fn();

beforeEach(() => {
  stubAppStart();
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  client = {
    getAccountId: () => 'cf', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getMailboxes: vi.fn().mockResolvedValue(folders),
    // The reader reads the body of a message selected without one: the listed row, as this server has it.
    getEmail: vi.fn(async (id: string) => { const listed = useEmailStore.getState().emails.find((e) => e.id === id); return listed ? { ...listed, bodyValues: {} } : null; }),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, mailLayout: 'split', archiveMode: 'single', deleteAction: 'trash' } as never);
  moveToMailbox.mockReset().mockResolvedValue(true);
  moveThreadToMailbox.mockReset().mockResolvedValue(true);
  useEmailStore.setState({
    emails: [groupMessage], selectedEmail: groupMessage, selectedMailbox: '', selectedKeyword: 'red', mailboxes: folders,
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, error: null, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    selectedEmailKeys: new Set(),
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
    moveToMailbox, moveThreadToMailbox,
  } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a reply to a message of the group\'s Inbox', () => {
  it('flags the group\'s message as answered after the own Inbox, with its own message of that id, was opened', async () => {
    // $answered goes with $seen in one Email/set (#1756).
    const batchUpdateKeywords = vi.fn().mockResolvedValue(undefined);
    client.batchUpdateKeywords = batchUpdateKeywords;
    const sendEmail = vi.fn().mockResolvedValue({ scheduled: false });
    const unstamped = { ...groupMessage, sourceClientAccountId: undefined, sourceAccountId: undefined } as Email;
    useEmailStore.setState({ selectedMailbox: 'ce:a', selectedKeyword: null, emails: [unstamped], selectedEmail: unstamped, sendEmail } as never);

    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub reply', {}, { timeout: 5000 }));
    const send = await screen.findByText('stub send', {}, { timeout: 5000 });
    // The own Inbox is opened while the reply is written.
    const ownMessage = { ...unstamped, subject: 'A own one', mailboxIds: { a: true } } as Email;
    act(() => { useEmailStore.setState({ selectedMailbox: 'a', emails: [ownMessage], selectedEmail: null } as never); });
    fireEvent.click(send);

    await waitFor(() => expect(batchUpdateKeywords).toHaveBeenCalled());
    expect(batchUpdateKeywords).toHaveBeenCalledWith(['eaaaaab'], { 'keywords/$answered': true, 'keywords/$seen': true }, 'ce');
  });
});

describe('a reply while the inbox of another login is opened', () => {
  // The question before sending names this login (composer-sending-account.test.tsx).
  it('still says that the message came to the login it was opened in', async () => {
    const own = { ...groupMessage, sourceClientAccountId: undefined, sourceAccountId: undefined, mailboxIds: { a: true } } as Email;
    useEmailStore.setState({ selectedMailbox: 'a', selectedKeyword: null, emails: [own], selectedEmail: own } as never);
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub reply', {}, { timeout: 5000 }));
    await screen.findByText('stub send', {}, { timeout: 5000 });
    act(() => { useEmailStore.setState({ viewingAccountId: 'login-b', accountMailboxes: { 'login-b': [mailbox('a', 'inbox', 'cg')] }, emails: [], selectedEmail: null } as never); });
    expect(screen.getByText('stub send')).toBeInTheDocument();
    expect(composer.receivedLogin).toBe('login-a');
  });
});

describe('a send from the identity of a login that has no client', () => {
  it('sends nothing through the active login, keeps the composer and says why', async () => {
    const sendEmail = vi.fn().mockResolvedValue({ scheduled: false });
    useEmailStore.setState({ sendEmail } as never);
    sendOutcome.current = null;

    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub reply', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByText('stub send as b', {}, { timeout: 5000 }));

    await waitFor(() => expect(sendOutcome.current).not.toBeNull());
    await expect(sendOutcome.current).resolves.toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts.map(t => t.title)).toContain('notifications.error_sending');
    expect(screen.getByText('stub send as b')).toBeTruthy();
  });
});

describe('discarding a draft another login saved', () => {
  it('deletes it through that login', async () => {
    const deleteEmail = vi.fn().mockResolvedValue(undefined);
    const other = { deleteEmail, ...draftMethods(deleteEmail) };
    client.deleteEmail = vi.fn();
    useAuthStore.setState({ getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' ? other : undefined) as never });

    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub reply', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByText('stub discard', {}, { timeout: 5000 }));

    await waitFor(() => expect(other.deleteEmail).toHaveBeenCalledWith('maaaaad', 'cg'));
    expect(client.deleteEmail).not.toHaveBeenCalled();
  });

  it('leaves it alone, and says so, once that login is gone', async () => {
    client.deleteEmail = vi.fn();

    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub reply', {}, { timeout: 5000 }));
    fireEvent.click(await screen.findByText('stub discard', {}, { timeout: 5000 }));

    await waitFor(() => expect(useToastStore.getState().toasts.map(t => t.title)).toContain('email_composer.discard_signed_out'));
    expect(client.deleteEmail).not.toHaveBeenCalled();
  });
});

describe('the open message of a group account in a tag view', () => {
  it('is archived into the group\'s Archive, not the own one', async () => {
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub archive', {}, { timeout: 5000 }));
    await waitFor(() => expect(moveThreadToMailbox).toHaveBeenCalled());
    expect(moveThreadToMailbox).toHaveBeenCalledWith(client, 'eaaaaab', 'ce:k', 'login-a/ce:eaaaaab', expect.any(Function));
  });

  it('is deleted into the group\'s Deleted Items, not the own one', async () => {
    client.moveToTrash = vi.fn().mockResolvedValue(undefined);
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub delete', {}, { timeout: 5000 }));
    await waitFor(() => expect(client.moveToTrash).toHaveBeenCalled());
    expect(client.moveToTrash).toHaveBeenCalledWith('eaaaaab', 'b', 'ce', false);
  });

  it('is tagged in its account', async () => {
    client.batchUpdateKeywords = vi.fn().mockResolvedValue(undefined);
    const ownMessage = { ...groupMessage, subject: 'A own one', mailboxIds: { a: true }, sourceClientAccountId: undefined, sourceAccountId: undefined } as Email;
    useEmailStore.setState({ selectedMailbox: 'a', selectedKeyword: null, emails: [ownMessage] } as never);
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub tag', {}, { timeout: 5000 }));
    await waitFor(() => expect(client.batchUpdateKeywords).toHaveBeenCalled());
    expect(vi.mocked(client.batchUpdateKeywords as () => void).mock.calls.map((call: unknown[]) => [call[0], call[2]])).toEqual([[['eaaaaab'], 'ce']]);
  });

  it('is deleted from its own folder, whatever folder is open, and says so', async () => {
    const theirs = { getAccountId: () => 'cf', getServerUrl: () => 'https://other.example', moveToTrash: vi.fn().mockResolvedValue(undefined) };
    useAuthStore.setState({
      getClientForAccount: (id: string) => ({ 'login-a': client, 'login-b': theirs }[id]) as never,
      getAllConnectedClients: () => new Map([['login-a', client], ['login-b', theirs]]) as never,
    });
    client.getServerUrl = () => 'https://mail.example';
    // In its Inbox and its Trash; the Trash open here is not that one.
    const other = markOrigin({ ...groupMessage, mailboxIds: { a: true, b: true }, bodyValues: {}, sourceClientAccountId: undefined, sourceAccountId: undefined }, mailOrigin('https://other.example', 'cf', 'cf'));
    useEmailStore.setState({ selectedMailbox: 'b', selectedKeyword: null, emails: [], selectedEmail: other, accountMailboxes: { 'login-b': [mailbox('a', 'inbox', 'cf'), mailbox('b', 'trash', 'cf')] } } as never);
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub delete', {}, { timeout: 5000 }));
    await waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.title)).toEqual(['mail_list_extra.moved_to_trash']));
    expect(theirs.moveToTrash).toHaveBeenCalledTimes(1);
  });

  it('stays where it is, and says so, once its login is signed out', async () => {
    const other = markOrigin({ ...groupMessage, bodyValues: {}, sourceClientAccountId: undefined, sourceAccountId: undefined }, mailOrigin('https://other.example', 'x', 'x'));
    useEmailStore.setState({ selectedMailbox: 'a', selectedKeyword: null, emails: [other], selectedEmail: other } as never);
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub archive', {}, { timeout: 5000 }));
    await waitFor(() => expect(useToastStore.getState().toasts.map((t) => [t.title, t.message])).toEqual([['notifications.error_archiving', 'notifications.not_connected']]));
    expect(moveThreadToMailbox).not.toHaveBeenCalled();
  });

  describe('before the group\'s folders are loaded', () => {
    beforeEach(() => {
      client.createMailbox = vi.fn();
      useEmailStore.setState({ mailboxes: folders.filter((folder) => !folder.isShared) } as never);
    });

    it('is archived into the group\'s Archive', async () => {
      render(<MailApp />);
      fireEvent.click(await screen.findByText('stub archive', {}, { timeout: 5000 }));
      await waitFor(() => expect(moveThreadToMailbox).toHaveBeenCalled());
      expect(vi.mocked(moveThreadToMailbox).mock.calls[0].slice(1, 3)).toEqual(['eaaaaab', 'ce:k']);
      expect(client.createMailbox).not.toHaveBeenCalled();
    });

    it('stays where it is, and says so, when they can\'t be read', async () => {
      client.getMailboxes = vi.fn().mockRejectedValue(new Error('offline'));
      render(<MailApp />);
      fireEvent.click(await screen.findByText('stub archive', {}, { timeout: 5000 }));
      await waitFor(() => expect(useToastStore.getState().toasts.map((t) => t.title)).toContain('notifications.error_archiving'));
      expect(client.createMailbox).not.toHaveBeenCalled();
      expect(moveThreadToMailbox).not.toHaveBeenCalled();
    });
  });
});

describe('archiving a group message by month', () => {
  // The group's Archive `k` already holds 2026/10, as the list names them:
  // store ids and parents namespaced `ce:...`, the server's ids bare.
  const year = { ...mailbox('y1', undefined, 'ce', true), name: '2026', parentId: 'ce:k' };
  const month = { ...mailbox('m1', undefined, 'ce', true), name: '10', parentId: 'ce:y1' };
  const withMonth = [...folders, year, month] as Mailbox[];

  beforeEach(() => {
    useSettingsStore.setState({ archiveMode: 'month' } as never);
    client.createMailbox = vi.fn();
  });

  it('reuses the year and month folders in a tag view', async () => {
    useEmailStore.setState({ mailboxes: withMonth } as never);
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub archive', {}, { timeout: 5000 }));
    await waitFor(() => expect(moveThreadToMailbox).toHaveBeenCalled());
    expect(client.createMailbox).not.toHaveBeenCalled();
    expect(moveThreadToMailbox).toHaveBeenCalledWith(client, 'eaaaaab', 'ce:m1', 'login-a/ce:eaaaaab', expect.any(Function));
  });

  it('reuses them with the group\'s Inbox open', async () => {
    const unstamped = { ...groupMessage, sourceClientAccountId: undefined, sourceAccountId: undefined } as Email;
    useEmailStore.setState({ mailboxes: withMonth, selectedMailbox: 'ce:a', selectedKeyword: null, emails: [unstamped], selectedEmail: unstamped } as never);
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub archive', {}, { timeout: 5000 }));
    await waitFor(() => expect(moveThreadToMailbox).toHaveBeenCalled());
    expect(client.createMailbox).not.toHaveBeenCalled();
    expect(moveThreadToMailbox).toHaveBeenCalledWith(client, 'eaaaaab', 'ce:m1', 'eaaaaab', expect.any(Function));
  });

  // The own account has a folder with the server id of the group's Archive,
  // with 2026/10 below it (live on 0.16: a's "Shared" folder is `h`, and so
  // was the group's Archive).
  it('does not take the own account\'s namesake folders', async () => {
    const unstamped = { ...groupMessage, sourceClientAccountId: undefined, sourceAccountId: undefined } as Email;
    const ownNamesakes = [
      { ...mailbox('k', undefined, 'cf'), name: 'Shared' },
      { ...mailbox('oy', undefined, 'cf'), name: '2026', parentId: 'k' },
      { ...mailbox('om', undefined, 'cf'), name: '10', parentId: 'oy' },
    ];
    useEmailStore.setState({ mailboxes: [...ownNamesakes, ...withMonth], selectedMailbox: 'ce:a', selectedKeyword: null, emails: [unstamped], selectedEmail: unstamped } as never);
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub archive', {}, { timeout: 5000 }));
    await waitFor(() => expect(moveThreadToMailbox).toHaveBeenCalled());
    expect(moveThreadToMailbox).toHaveBeenCalledWith(client, 'eaaaaab', 'ce:m1', 'eaaaaab', expect.any(Function));
  });

  it('archives into the year and month folders it had to create', async () => {
    const made: Mailbox[] = [];
    // The server names folders without their account.
    const asOnServer = (folder: Mailbox): Mailbox => ({ ...folder, id: folder.originalId ?? folder.id, originalId: undefined });
    client.getMailboxes = vi.fn(async () => [...folders.filter((folder) => folder.isShared).map(asOnServer), ...made]);
    client.createMailbox = vi.fn(async (name: string, parentId: string) => {
      made.push(asOnServer({ ...mailbox(`n${made.length + 1}`, undefined, 'ce', true), name, parentId }));
      return made[made.length - 1];
    });
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub archive', {}, { timeout: 5000 }));
    await waitFor(() => expect(moveThreadToMailbox).toHaveBeenCalled());
    expect(made.map(({ id, name, parentId }) => [id, name, parentId])).toEqual([['n1', '2026', 'k'], ['n2', '10', 'n1']]);
    expect(vi.mocked(moveThreadToMailbox).mock.calls[0].slice(1, 3)).toEqual(['eaaaaab', 'ce:n2']);
  });

  it('creates a missing year folder in the group account with the group\'s Inbox open', async () => {
    const unstamped = { ...groupMessage, sourceClientAccountId: undefined, sourceAccountId: undefined } as Email;
    useSettingsStore.setState({ archiveMode: 'year' } as never);
    (client.createMailbox as ReturnType<typeof vi.fn>).mockResolvedValue({ ...mailbox('y2', undefined, 'ce', true), id: 'y2', name: '2026' });
    useEmailStore.setState({ selectedMailbox: 'ce:a', selectedKeyword: null, emails: [unstamped], selectedEmail: unstamped } as never);
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub archive', {}, { timeout: 5000 }));
    await waitFor(() => expect(client.createMailbox).toHaveBeenCalled());
    expect(client.createMailbox).toHaveBeenCalledWith('2026', 'k', 'ce', undefined);
  });
});

describe('shared message deep link from the personal Inbox (#1491)', () => {
  it('selects the shared folder for a freshly fetched message without source stamps', async () => {
    window.history.replaceState(null, '', '/mail/message/eaaaaab?owner=ce');
    const email = { ...groupMessage, mailboxIds: { 'ce:a': true }, sourceClientAccountId: undefined, sourceAccountId: undefined } as Email;
    const fetchContent = vi.fn().mockImplementation(async () => {
      useEmailStore.setState({ selectedEmail: email });
      return email;
    });
    const fetchEmails = vi.fn().mockResolvedValue(undefined);
    useEmailStore.setState({
      emails: [], selectedEmail: null, selectedMailbox: 'a', selectedKeyword: null,
      fetchEmailContent: fetchContent, fetchEmails,
    });
    const mounted = render(<MailApp linkSegments={['message', 'eaaaaab']} />);
    try {
      // Fetched without opening: it opens with its conversation, in the reading pane.
      await waitFor(() => expect(fetchContent).toHaveBeenCalledWith(client, 'eaaaaab', 'ce', { select: false }));
      await waitFor(() => expect(useEmailStore.getState().selectedMailbox).toBe('ce:a'));
      // Selected first, its list loading after under the list's loading state.
      expect(fetchEmails).toHaveBeenCalledWith(client, 'ce:a');
      expect(useEmailStore.getState().selectedEmail?.subject).toBe('GRP one');
    } finally {
      mounted.unmount();
      window.history.replaceState(null, '', '/');
    }
  });

  it('opens the shared Inbox for a grouped notification of the shared account', async () => {
    window.history.replaceState(null, '', '/mail/folder/inbox?owner=ce');
    useEmailStore.setState({ emails: [], selectedEmail: null, selectedMailbox: 'a', selectedKeyword: null } as never);
    const mounted = render(<MailApp linkSegments={['folder', 'inbox']} />);
    try {
      await waitFor(() => expect(useEmailStore.getState().selectedMailbox).toBe('ce:a'));
    } finally {
      mounted.unmount();
      window.history.replaceState(null, '', '/');
    }
  });
});
