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

// "File in folder" in a reply: once sent, the reply goes into the folder as
// well as Sent, and the message it answers moves there.

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ onReply }: { onReply?: () => void }) => (
    <div data-testid="reader"><button type="button" onClick={() => onReply?.()}>reply</button></div>
  ),
}));
type ComposerProps = {
  fileTargets?: Mailbox[];
  onSend?: (data: Record<string, unknown>, state?: Record<string, unknown>) => Promise<unknown>;
};
vi.mock('@/components/email/email-composer', () => ({
  EmailComposer: ({ fileTargets, onSend }: ComposerProps) => (
    <div data-testid="composer" data-file-targets={(fileTargets ?? []).map((m) => m.id).join(',')}>
      <button type="button" onClick={() => void onSend?.(
        { to: ['sam@example.org'], cc: [], bcc: [], subject: 'Re: Lunch tomorrow?', body: 'Works for me', fileInMailboxId: fileTargets?.at(-1)?.id },
        { mode: 'reply', body: '<p>Works for me</p>', to: 'sam@example.org', cc: '', bcc: '', subject: 'Re: Lunch tomorrow?', draftId: 'd-1', attachments: [], fileInMailboxId: fileTargets?.at(-1)?.id },
      )}>composer send</button>
    </div>
  ),
}));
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
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }), getCachedConfig: () => null }));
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
vi.mock('@/components/email/structured-mail/structured-mail-cards', () => ({ StructuredMailCards: () => null }));

const { MailApp } = await import('../mail-app');

function mailbox(id: string, role: string | undefined, totalEmails = 3): Mailbox {
  return {
    id, name: role ?? id, role, sortOrder: 0, totalEmails, unreadEmails: 0, totalThreads: 3, unreadThreads: 0, isSubscribed: true,
    myRights: { mayAddItems: true },
  } as Mailbox;
}
const original = {
  id: 'm1', threadId: 't-m1', subject: 'Lunch tomorrow?', receivedAt: new Date(Date.UTC(2026, 9, 31, 10, 30)).toISOString(),
  keywords: { $seen: true }, mailboxIds: { inbox: true }, from: [{ name: 'Sam', email: 'sam@example.org' }],
  to: [{ name: 'Me', email: 'a@example.org' }],
} as unknown as Email;

const realMove = useEmailStore.getState().moveToMailboxCrossAware;
let client: Record<string, ReturnType<typeof vi.fn> | (() => unknown)>;
let sendEmail: ReturnType<typeof vi.fn>;
let moveToMailboxCrossAware: ReturnType<typeof vi.fn>;

function setUp(sendDelaySeconds: number) {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  forgetEmailPrefetches();
  const folders = [mailbox('inbox', 'inbox'), mailbox('sent', 'sent', 51), mailbox('drafts', 'drafts'), mailbox('projects', undefined)];
  client = {
    getAccountId: () => 'acc', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => true, getSession: () => null,
    getMailboxes: vi.fn().mockResolvedValue(folders),
    getThread: vi.fn(async (threadId: string) => ({ id: threadId, emailIds: ['m1'] })),
    getSomeEmails: vi.fn(async () => [original]),
    getEmail: vi.fn(async () => ({ ...original, bodyValues: {} })),
    markAsRead: vi.fn().mockResolvedValue(undefined),
    addEmailToMailbox: vi.fn().mockResolvedValue(undefined),
    moveEmail: vi.fn().mockResolvedValue(undefined),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({
    enableUnifiedMailbox: false, interfaceLayout: 'default', mailLayout: 'split', disableThreading: false,
    sendDelaySeconds, sendConfirmation: false, placeholderWarningEnabled: false, attachmentReminderEnabled: false,
  } as never);
  sendEmail = vi.fn(async () => {
    if (!sendDelaySeconds) return { scheduled: false, emailId: 'sent-1', emailAccountId: 'acc' };
    const sendAt = new Date(Date.now() + sendDelaySeconds * 1000).toISOString();
    useEmailStore.setState({
      pendingUndoSend: { submissionId: 'sub-1', emailId: 'sent-1', sendAt, isSmime: false, countsBefore: { sent: 51, scheduled: 0 } },
    } as never);
    return { scheduled: true, emailId: 'sent-1', emailAccountId: 'acc', emailSubmissionId: 'sub-1', sendAt };
  });
  moveToMailboxCrossAware = vi.fn().mockResolvedValue(true);
  useEmailStore.setState({
    emails: [original], selectedEmail: original, selectedMailbox: 'inbox', selectedKeyword: null, mailboxes: folders,
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', scheduledTotal: 0, pendingUndoSend: null,
    selectedEmailKeys: new Set(), unreadSection: null, listRows: null,
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
    // The reader's own body fetch (rethrow) gets the message it has open; other callers get nothing, as before.
    fetchEmailContent: vi.fn(async (_client: unknown, id: string, _owner?: string, options?: { rethrow?: boolean }) => { if (!options?.rethrow) return undefined; const { emails, selectedEmail } = useEmailStore.getState(); const known = emails.find((e) => e.id === id) ?? (selectedEmail?.id === id ? selectedEmail : undefined); return known ? { ...known, bodyValues: {} } : null; }),
    markEmailKeyword: vi.fn().mockResolvedValue(undefined),
    sendEmail, moveToMailboxCrossAware,
  } as never);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function replyAndSend() {
  render(<MailApp />);
  await screen.findByTestId('reader', {}, { timeout: 5000 });
  fireEvent.click(screen.getByRole('button', { name: 'reply' }));
  const composer = await screen.findByTestId('composer');
  const targets = composer.getAttribute('data-file-targets');
  fireEvent.click(screen.getByRole('button', { name: 'composer send' }));
  return targets;
}

const toastTitled = (title: string) => useToastStore.getState().toasts.find((t) => t.title === title);

describe('File in folder', () => {
  beforeEach(() => setUp(0));

  it("offers the original's folders and files the reply and the original in the one picked", async () => {
    expect(await replyAndSend()).toBe('inbox,projects');

    await waitFor(() => expect(client.addEmailToMailbox).toHaveBeenCalledWith('sent-1', 'projects', undefined));
    await waitFor(() => expect(moveToMailboxCrossAware).toHaveBeenCalledWith(client, 'm1', 'projects', expect.any(String)));
    expect(toastTitled('email_composer.file_in_failed')).toBeUndefined();
  });

  it('says so when the original could not be moved', async () => {
    moveToMailboxCrossAware.mockRejectedValue(new Error('forbidden'));
    await replyAndSend();
    await waitFor(() => expect(toastTitled('email_composer.file_in_failed')).toBeDefined());
  });
});

describe('File in folder with Undo send', () => {
  beforeEach(() => setUp(5));

  it('files nothing while the send can still be undone', async () => {
    await replyAndSend();
    await waitFor(() => expect(sendEmail).toHaveBeenCalled());
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    expect(client.addEmailToMailbox).not.toHaveBeenCalled();
    expect(moveToMailboxCrossAware).not.toHaveBeenCalled();
  });
});

// Another folder may be open by the time the message is filed: while it is
// sent, or when the Undo time is over. Ids are the same in every account, so
// its list can hold another message with the answered one's id.
describe('File in folder once a folder of another account is open', () => {
  const own = (id: string, role?: string) => ({ ...mailbox(id, role), accountId: 'acc', isShared: false }) as Mailbox;
  const team = (id: string, role?: string) => ({ ...mailbox(id, role), id: `team:${id}`, originalId: id, accountId: 'team', isShared: true }) as Mailbox;
  const folders = [own('inbox', 'inbox'), own('sent', 'sent'), own('projects'), team('inbox', 'inbox'), team('projects')];

  /** The message answered is in the inbox `open`; every request that names a message is noted with the account it goes to. */
  function setUpAccounts(open: string, sendDelaySeconds: number) {
    setUp(sendDelaySeconds);
    client.getServerUrl = () => 'https://mail.example';
    for (const method of ['copyEmailAcrossAccounts', 'batchMoveEmails', 'batchDeleteEmails', 'deleteEmail']) client[method] = vi.fn().mockResolvedValue(undefined);
    const answered = { ...original, mailboxIds: { [open]: true } };
    useEmailStore.setState({ mailboxes: folders, selectedMailbox: open, emails: [answered], selectedEmail: answered, moveToMailboxCrossAware: realMove } as never);
  }
  const requests = () => Object.fromEntries(['moveEmail', 'copyEmailAcrossAccounts', 'batchMoveEmails', 'batchDeleteEmails', 'deleteEmail']
    .map((method) => [method, (client[method] as ReturnType<typeof vi.fn>).mock.calls]).filter(([, calls]) => calls.length > 0));
  /** Opens a folder that lists another message with the answered one's id. */
  const openFolder = (id: string) => act(async () => {
    useEmailStore.getState().selectMailbox(id);
    useEmailStore.setState({ emails: [{ ...original, subject: 'Another message', mailboxIds: { [id]: true } }] } as never);
  });
  const overUndo = { timeout: 9000 };

  it.each([
    ['an own message, then the shared inbox', 'at once', 0, 'inbox', 'team:inbox', undefined],
    ['an own message, then the shared inbox', 'after the Undo time', 1, 'inbox', 'team:inbox', undefined],
    ['a shared message, then the own inbox', 'at once', 0, 'team:inbox', 'inbox', 'team'],
    ['a shared message, then the own inbox', 'after the Undo time', 1, 'team:inbox', 'inbox', 'team'],
  ])('files the message answered: %s, %s', async (_what, _when, delay, answeredIn, openedThen, account) => {
    setUpAccounts(answeredIn, delay);
    const send = sendEmail.getMockImplementation() as () => Promise<unknown>;
    const sending = Promise.withResolvers<void>();
    sendEmail.mockImplementation(async () => { await sending.promise; return send(); });
    await replyAndSend();
    await waitFor(() => expect(sendEmail).toHaveBeenCalled());
    await openFolder(openedThen);
    sending.resolve();
    await waitFor(() => expect(requests()).not.toEqual({}), overUndo);
    expect(requests()).toEqual({ moveEmail: [['m1', 'projects', account]] });
    // The other message stays listed.
    expect(useEmailStore.getState().emails.map((email) => email.subject)).toEqual(['Another message']);
  }, 20_000);

  it('files the message answered with its folder still open, and takes it off the list', async () => {
    setUpAccounts('team:inbox', 0);
    await replyAndSend();
    await waitFor(() => expect(requests()).toEqual({ moveEmail: [['m1', 'projects', 'team']] }));
    await waitFor(() => expect(useEmailStore.getState().emails).toEqual([]));
  });

  it('files the message answered through its own login once another login is the active one', async () => {
    setUpAccounts('inbox', 1);
    await replyAndSend();
    await waitFor(() => expect(sendEmail).toHaveBeenCalled());
    // The other login's server numbers its accounts and messages the same.
    const other = { ...client, moveEmail: vi.fn().mockResolvedValue(undefined) };
    const first = client;
    await act(async () => {
      useAuthStore.setState({
        activeAccountId: 'login-b', client: other as never,
        getClientForAccount: (id: string) => ({ 'login-a': first, 'login-b': other })[id] as never,
      });
      useEmailStore.setState({ emails: [{ ...original, subject: 'Another message' }] } as never);
    });
    await waitFor(() => expect(requests()).not.toEqual({}), overUndo);
    expect(requests()).toEqual({ moveEmail: [['m1', 'projects', undefined]] });
    expect(other.moveEmail).not.toHaveBeenCalled();
    // Nor does the other login's list lose the message with its id.
    expect(useEmailStore.getState().emails.map((email) => email.subject)).toEqual(['Another message']);
  }, 20_000);
});
