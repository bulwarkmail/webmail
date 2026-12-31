import { draftMethods } from '@/lib/__tests__/helpers/draft-methods';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useIdentityStore } from '@/stores/identity-store';
import { undoDelaySeconds } from '@/lib/outgoing/undo-delay';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useToastStore } from '@/stores/toast-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { forgetEmailPrefetches } from '@/lib/email-prefetch';
import { threadKeyFor } from '@/lib/thread-utils';
import { stubAppStart } from './helpers/app-start';
import * as signatureImages from '@/lib/signature-image-fetch';

// mail-p2-1: a quick reply that went out shows in the open conversation at
// once. mail-p2-8: during its Undo window it isn't counted in Sent or
// Scheduled and the message isn't marked answered; Undo takes it out of the
// conversation and puts the text back into the quick reply box, leaving no
// draft behind.

vi.mock('next/dynamic', async () => (await import('./helpers/mail-app-mocks')).lazyDynamic());
type ViewerProps = { mvConversation?: { id: string; isScheduled?: boolean }[]; onQuickReply?: (body: string, extra?: { quickReplyKey?: string; signal?: AbortSignal }) => Promise<boolean | void>; onReply?: () => void; onSaveQuickReplyDraft?: (body: string, extra?: { email?: unknown; login?: string }) => Promise<string | void> };
// The reader's quick reply box, as lib/quick-reply-boxes.ts sees it.
const quickBox = vi.hoisted(() => ({ key: 'm1-box', text: '', open: true, pictures: new AbortController() }));
// A quick reply that did not go out, saved by the reader after it moved on (useQuickReply).
const savedReply = vi.hoisted(() => ({ text: 'Count me in', login: 'login-b', id: null as string | null | undefined }));
vi.mock('@/components/email/thread-conversation-view', () => ({}));
vi.mock('@/components/email/email-viewer', async () => {
  const { useEffect } = await import('react');
  const { registerQuickReplyBox } = await import('@/lib/quick-reply-boxes');
  return {
    EmailViewer: ({ mvConversation, onQuickReply, onReply, onSaveQuickReplyDraft }: ViewerProps) => {
      useEffect(() => (quickBox.open ? registerQuickReplyBox({ key: () => quickBox.key, text: () => quickBox.text, keep: (text) => { quickBox.text = text; } }) : undefined), []);
      return (
        <div>
          <div data-testid="reader">{mvConversation ? mvConversation.map((e) => e.id).join(',') : 'no conversation'}</div>
          <div data-testid="reader-scheduled">{(mvConversation ?? []).filter((e) => e.isScheduled).map((e) => e.id).join(',')}</div>
          <button type="button" onClick={() => void onQuickReply?.('Thanks, see you there', { quickReplyKey: quickBox.key, signal: quickBox.pictures.signal })}>quick send</button>
          <button type="button" onClick={() => onReply?.()}>reply</button>
          <button type="button" onClick={() => void onSaveQuickReplyDraft?.(savedReply.text, { email: { id: 'm1', subject: 'Plans', from: [{ email: 'ben@example.org' }], to: [{ email: 'a@example.org' }], messageId: ['m1@example.org'] }, login: savedReply.login }).then((id) => { savedReply.id = id ?? null; })}>save unsent reply</button>
        </div>
      );
    },
  };
});
type ComposerProps = {
  mode: string;
  initialData?: { draftId?: string | null; body?: string; draftAccountId?: string; draftLocalAccountId?: string; answers?: unknown } | null;
  onSend?: (data: Record<string, unknown>, state?: Record<string, unknown>) => Promise<unknown>;
  popOut?: (login: string | null) => { handOver: (state: unknown) => unknown } | null;
};
const handOver = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-popouts-available', async (importOriginal) => ({ ...(await importOriginal<object>()), usePopoutsAvailable: () => true }));
vi.mock('@/lib/popout/open', async (importOriginal) => ({ ...(await importOriginal<object>()), openComposerWindow: () => ({ cancel: () => {}, handOver }) }));
vi.mock('@/components/email/email-composer', () => ({
  EmailComposer: ({ mode, initialData, onSend, popOut }: ComposerProps) => (
    <div data-testid="composer" data-mode={mode} data-draft={initialData?.draftId ?? ''} data-place={`${initialData?.draftLocalAccountId}/${initialData?.draftAccountId}`} data-body={initialData?.body ?? ''}>
      <button type="button" onClick={() => void onSend?.(
        { to: ['sam@example.org'], cc: [], bcc: [], subject: 'Re: Lunch tomorrow?', body: 'Works for me', ...(initialData?.answers ? { answers: initialData.answers, inReplyTo: ['m1@example.org'] } : {}) },
        { mode: initialData?.answers ? 'compose' : 'reply', body: '<p>Works for me</p>', to: 'sam@example.org', cc: '', bcc: '', subject: 'Re: Lunch tomorrow?', draftId: 'd-1', attachments: [] },
      )}>composer send</button>
      <button type="button" onClick={() => popOut?.('login-a')?.handOver({ ...initialData, mode })}>pop out</button>
    </div>
  ),
}));
vi.mock('@/components/layout/sidebar', () => ({
  Sidebar: ({ scheduledTotal, mailboxes }: { scheduledTotal?: number; mailboxes: Mailbox[] }) => (
    <div data-testid="sidebar-counts">{`scheduled ${scheduledTotal} sent ${mailboxes.find((m) => m.role === 'sent')?.totalEmails}`}</div>
  ),
}));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/layout/mobile-header', () => ({ MobileHeader: () => null }));
vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/layout/mv-side-panel', () => ({ MvSidePanel: () => null }));
vi.mock('@/components/email/message-list-tabs', () => ({ useMessageListPanelProps: (id: string) => ({ id }), MessageListTabs: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => <input aria-label="stub search field" data-search-input /> }));
vi.mock('@/components/tour/tour-provider', () => ({ useTour: () => ({ activeTour: null, registerStep: vi.fn() }) }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }), getCachedConfig: () => null }));
vi.mock('@/hooks/use-identity-sync', () => ({ useIdentitySync: () => {} }));
vi.mock('@/hooks/use-pro-multi-account-identities', () => ({ useProMultiAccountIdentities: () => [], cachedIdentitiesForAccount: () => undefined }));
vi.mock('@/hooks/use-pro-multi-account-mailboxes', () => ({ useProMultiAccountMailboxes: () => {} }));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => null, canWopiOpen: () => false }));
vi.mock('@/hooks/use-browser-navigation', () => ({ useBrowserNavigation: () => {} }));
vi.mock('@/hooks/use-media-query', async () => (await import('./helpers/mail-app-mocks')).desktopScreen());
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));
vi.mock('@/components/email/email-list', () => ({ EmailList: () => <div>message list</div> }));

const { MailApp } = await import('../mail-app');

function mailbox(id: string, role: string, totalEmails = 3): Mailbox {
  return {
    id, name: role, role, sortOrder: 0, totalEmails, unreadEmails: 0, totalThreads: 3, unreadThreads: 0, isSubscribed: true,
  } as Mailbox;
}
const row = (id: string, minute: number, extra: Partial<Email> = {}) => ({
  id, threadId: 't-m1', subject: 'Lunch tomorrow?', receivedAt: new Date(Date.UTC(2026, 9, 31, 10, minute)).toISOString(),
  keywords: { $seen: true }, mailboxIds: { inbox: true }, from: [{ name: 'Sam', email: 'sam@example.org' }],
  to: [{ name: 'Me', email: 'a@example.org' }], ...extra,
}) as unknown as Email;

let client: Record<string, ReturnType<typeof vi.fn> | ((...args: never[]) => unknown)>;
let sendEmail: ReturnType<typeof vi.fn>;
let markEmailKeyword: ReturnType<typeof vi.fn>;
let cancelUndoSend: ReturnType<typeof vi.fn>;
let folders: Mailbox[];
/** The account a send is submitted in, when not the login's own. */
let sentIn: string | undefined;
/** Another folder is opened, with messages of the same ids. */
const openOtherLogin = () => act(() => { useEmailStore.setState({ viewingAccountId: 'login-b', accountMailboxes: { 'login-b': folders }, emails: [] } as never); });

beforeEach(() => {
  sentIn = undefined;
  stubAppStart();
  useToastStore.setState({ toasts: [] });
  Object.assign(quickBox, { key: 'm1-box', text: '', open: true, pictures: new AbortController() });
  Object.assign(savedReply, { text: 'Count me in', login: 'login-b', id: undefined });
  clearAllHooks();
  forgetEmailPrefetches();
  folders = [mailbox('inbox', 'inbox'), mailbox('sent', 'sent', 51), mailbox('drafts', 'drafts')];
  const thread = [row('m0', 0, { mailboxIds: { inbox: true } }), row('m1', 30)];
  const deleteEmail = vi.fn().mockResolvedValue(undefined);
  client = {
    ...draftMethods(deleteEmail),
    getAccountId: () => 'acc', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => true, getSession: () => null,
    getMailboxes: vi.fn().mockResolvedValue(folders),
    getThread: vi.fn(async (threadId: string) => ({ id: threadId, emailIds: ['m0', 'm1'] })),
    getSomeEmails: vi.fn(async (ids: string[]) => thread.filter((e) => ids.includes(e.id))),
    getEmail: vi.fn(async (id: string) => ({ ...thread.find((e) => e.id === id)!, bodyValues: {} })),
    deleteEmail,
    markAsRead: vi.fn().mockResolvedValue(undefined),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({
    enableUnifiedMailbox: false, interfaceLayout: 'default', mailLayout: 'split', disableThreading: false,
    sendDelaySeconds: 5, sendConfirmation: false, placeholderWarningEnabled: false, attachmentReminderEnabled: false,
  } as never);
  sendEmail = vi.fn(async (...args: unknown[]) => {
    const options = args[16] as { localAccountId?: string } | undefined;
    const sendAt = new Date(Date.now() + 5000).toISOString();
    useEmailStore.setState({
      pendingUndoSend: {
        submissionId: 'sub-1', emailId: 'sent-1', identityId: 'i', sendAt, isSmime: false,
        countsBefore: { sent: 51, scheduled: 0 },
        localAccountId: options?.localAccountId, submissionAccountId: sentIn,
      },
    } as never);
    // The server files it in Sent and lists its submission at once.
    useEmailStore.setState({ scheduledTotal: 1, mailboxes: folders.map((m) => m.role === 'sent' ? { ...m, totalEmails: 52 } : m) } as never);
    return { scheduled: true, emailId: 'sent-1', emailSubmissionId: 'sub-1', submissionAccountId: sentIn, sendAt };
  });
  markEmailKeyword = vi.fn().mockResolvedValue(undefined);
  cancelUndoSend = vi.fn(async () => {
    useEmailStore.setState({ pendingUndoSend: null } as never);
    return { ...row('sent-1', 40), id: 'sent-1', mailboxIds: { drafts: true }, keywords: { $draft: true } };
  });
  const emails = [row('m1', 30)];
  useEmailStore.setState({
    emails, selectedEmail: emails[0], selectedMailbox: 'inbox', selectedKeyword: null, mailboxes: folders,
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', scheduledTotal: 0, pendingUndoSend: null,
    selectedEmailKeys: new Set(), unreadSection: null, listRows: null,
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
    // The reader's own body fetch (rethrow) gets the message it has open; other callers get nothing, as before.
    fetchEmailContent: vi.fn(async (_client: unknown, id: string, _owner?: string, options?: { rethrow?: boolean }) => { if (!options?.rethrow) return undefined; const { emails, selectedEmail } = useEmailStore.getState(); const known = emails.find((e) => e.id === id) ?? (selectedEmail?.id === id ? selectedEmail : undefined); return known ? { ...known, bodyValues: {} } : null; }),
    sendEmail, markEmailKeyword, cancelUndoSend,
  } as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a web picture on a quick reply', () => {
  const logo = 'https://brand.example/logo.png';
  let original: ReturnType<typeof useIdentityStore.getState>['identities'];
  beforeEach(() => {
    original = useIdentityStore.getState().identities;
    useIdentityStore.setState({ identities: [{
      id: 'me', email: 'a@example.org', name: 'Me', mayDelete: false, htmlSignature: `<img class="bulwark-embed" src="${logo}">`,
    }] });
    useSettingsStore.setState({ signatureReplyForwardEnabled: true });
  });
  afterEach(() => { act(() => useIdentityStore.setState({ identities: original })); });

  it('sends the reply with a link when leaving the message stops the picture request', async () => {
    const fetchImage = vi.spyOn(signatureImages, 'fetchSignatureImage').mockImplementation((_url, signal) =>
      new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('Closed')))));
    render(<MailApp />);
    fireEvent.click(await screen.findByText('quick send'));
    await waitFor(() => expect(fetchImage).toHaveBeenCalledOnce());
    await act(async () => {
      useEmailStore.setState({ selectedEmail: row('m0', 0) });
      quickBox.pictures.abort();
    });
    await waitFor(() => expect(sendEmail).toHaveBeenCalledOnce());
    expect(sendEmail.mock.calls[0][10]).toContain(logo);
    expect(sendEmail.mock.calls[0][10]).not.toContain('bulwark-embed');
  });

  it('undoes through the sending login when the user switched accounts while the picture waited', async () => {
    const clientB = { ...client, getAccountId: () => 'acc-b', getUsername: () => 'b@example.org' };
    useAuthStore.setState({
      getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' ? clientB : undefined) as never,
      getAllConnectedClients: () => new Map([['login-a', client], ['login-b', clientB]]) as never,
    });
    const fetchImage = vi.spyOn(signatureImages, 'fetchSignatureImage').mockImplementation((_url, signal) =>
      new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new Error('Closed')))));
    render(<MailApp />);
    fireEvent.click(await screen.findByText('quick send'));
    await waitFor(() => expect(fetchImage).toHaveBeenCalledOnce());
    await act(async () => {
      useAuthStore.setState({ activeAccountId: 'login-b', client: clientB as never });
      quickBox.pictures.abort();
    });
    await waitFor(() => expect(sendEmail).toHaveBeenCalledOnce());
    const undo = await waitFor(() => {
      const toast = useToastStore.getState().toasts.find((t) => t.action);
      expect(toast).toBeTruthy();
      return toast!;
    });
    await act(async () => { undo.action!.onClick(); });
    await waitFor(() => expect(cancelUndoSend).toHaveBeenCalledOnce());
    expect(cancelUndoSend.mock.calls[0][0]).toBe(client);
  });
});

describe('a quick reply in its Undo window', () => {
  it.each([true, false])('uses the sending account for Undo when only one account supports it (shared=%s)', async (shared) => {
    const { identities } = useIdentityStore.getState();
    useIdentityStore.setState({ identities: [
      { id: 'me', email: 'personal@example.org', name: 'Me', mayDelete: false },
      { id: 'team', email: 'a@example.org', name: 'Team', mayDelete: false },
    ] });
    client.resolveSendAccountId = vi.fn(async (from: string) => from === 'a@example.org' ? 'team' : 'acc');
    client.hasDelayedSend = vi.fn((id?: string) => id === 'team' ? shared : !shared);
    if (!shared) sendEmail.mockResolvedValueOnce({ scheduled: false, emailId: 'sent-1' });
    try {
      render(<MailApp />);
      fireEvent.click(await screen.findByRole('button', { name: 'quick send' }, { timeout: 5000 }));
      await waitFor(() => expect(sendEmail).toHaveBeenCalledTimes(1));
      const args = sendEmail.mock.calls[0];
      expect(args[7]).toBe('a@example.org');
      if (shared) expect(undoDelaySeconds(args[14])).toBe(5);
      else expect(args[14]).toBeUndefined();
    } finally {
      act(() => useIdentityStore.setState({ identities }));
    }
  });

  it('shows in the conversation at once, counts nowhere and answers nothing yet; Undo puts it back in the box', async () => {
    render(<MailApp />);
    const reader = await screen.findByTestId('reader', {}, { timeout: 5000 });
    await waitFor(() => expect(reader).toHaveTextContent('m0,m1'));

    fireEvent.click(screen.getByRole('button', { name: 'quick send' }));
    await waitFor(() => expect(sendEmail).toHaveBeenCalled());
    await waitFor(() => expect(reader).toHaveTextContent('m0,m1,sent-1'));

    expect(markEmailKeyword).not.toHaveBeenCalled();
    expect(screen.getByTestId('sidebar-counts')).toHaveTextContent('scheduled 0 sent 51');

    const undo = await waitFor(() => {
      const toast = useToastStore.getState().toasts.find((t) => t.action);
      expect(toast).toBeTruthy();
      return toast!;
    });
    await act(async () => { undo.action!.onClick(); });
    await waitFor(() => expect(cancelUndoSend).toHaveBeenCalled());
    await waitFor(() => expect(reader).toHaveTextContent(/^m0,m1$/));
    // Back in the box of the message it answered, and the draft the undone send left goes.
    await waitFor(() => expect(quickBox.text).toBe('Thanks, see you there'));
    expect(client.deleteEmail).toHaveBeenCalledWith('sent-1', 'acc');
    expect(markEmailKeyword).not.toHaveBeenCalled();
  });

  it('Undo after the reader moved on: the reply stays a draft, the notice says so and opens it', async () => {
    sentIn = 'group';
    render(<MailApp />);
    const reader = await screen.findByTestId('reader', {}, { timeout: 5000 });
    await waitFor(() => expect(reader).toHaveTextContent('m0,m1'));

    fireEvent.click(screen.getByRole('button', { name: 'quick send' }));
    await waitFor(() => expect(sendEmail).toHaveBeenCalled());
    const undo = await waitFor(() => {
      const toast = useToastStore.getState().toasts.find((t) => t.action);
      expect(toast).toBeTruthy();
      return toast!;
    });
    // The box on screen is now under another message.
    quickBox.key = 'm7-box';
    await act(async () => { undo.action!.onClick(); });
    await waitFor(() => expect(cancelUndoSend).toHaveBeenCalled());
    const notice = await waitFor(() => {
      const found = useToastStore.getState().toasts.find((t) => t.title === 'email_viewer.quick_reply_saved_to_drafts');
      expect(found).toBeTruthy();
      return found!;
    });
    expect(notice.action?.label).toBe('compose_dock.open_draft');
    expect(quickBox.text).toBe('');
    expect(client.deleteEmail).not.toHaveBeenCalled();

    openOtherLogin();
    const readDraft = vi.fn(async (id: string, _account?: string) => ({ ...row(id, 40, { keywords: { $draft: true } }), bodyValues: {} }));
    client.getEmail = readDraft;
    act(() => notice.action!.onClick());
    const composer = await screen.findByTestId('composer');
    expect(readDraft.mock.calls.map(([id, account]) => [id, account])).toEqual([['sent-1', 'group']]);
    expect([composer.dataset.draft, composer.dataset.place]).toEqual(['sent-1', 'login-a/group']);
  });

  it.each([['another message', () => row('m7', 5)], ['no message', () => null]])('marks the message it answers when it is opened as a draft and sent beside %s', async (_what, beside) => {
    render(<MailApp />);
    await screen.findByTestId('reader', {}, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'quick send' }));
    const undo = await waitFor(() => useToastStore.getState().toasts.find((t) => t.action)!.action!);
    quickBox.key = 'm7-box';
    await act(async () => { undo.onClick(); });
    const open = await waitFor(() => useToastStore.getState().toasts.find((t) => t.title === 'email_viewer.quick_reply_saved_to_drafts')!.action!);
    act(() => { useEmailStore.setState({ emails: [], selectedEmail: beside() } as never); });
    client.getEmail = vi.fn(async (id: string) => ({ ...row(id, 40, { keywords: { $draft: true } }), bodyValues: {} }));
    act(() => open.onClick());
    await screen.findByTestId('composer');

    vi.useFakeTimers();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'composer send' })); });
    expect(sendEmail).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    expect(markEmailKeyword).toHaveBeenCalledExactlyOnceWith(client, 'm1', '$answered', expect.objectContaining({ clientAccountId: 'login-a' }));
  });

  it('an undone reply goes on where it was sent from', async () => {
    sentIn = 'group';
    render(<MailApp />);
    await screen.findByTestId('reader', {}, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'reply' }));
    await screen.findByTestId('composer');
    fireEvent.click(screen.getByRole('button', { name: 'composer send' }));
    const undo = await waitFor(() => {
      const toast = useToastStore.getState().toasts.find((t) => t.action);
      expect(toast).toBeTruthy();
      return toast!;
    });
    openOtherLogin();
    await act(async () => { undo.action!.onClick(); });
    const back = await screen.findByTestId('composer');
    expect([back.dataset.draft, back.dataset.place]).toEqual(['sent-1', 'login-a/group']);
  });

  it('brings an undone reply back into the dock, as it was', async () => {
    render(<MailApp />);
    await screen.findByTestId('reader', {}, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'reply' }));
    const composer = await screen.findByTestId('composer');
    expect(composer.closest('[data-reply-dock]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'composer send' }));
    await waitFor(() => expect(sendEmail).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId('composer')).toBeNull());
    expect(markEmailKeyword).not.toHaveBeenCalled();

    const undo = await waitFor(() => {
      const toast = useToastStore.getState().toasts.find((t) => t.action);
      expect(toast).toBeTruthy();
      return toast!;
    });
    await act(async () => { undo.action!.onClick(); });
    const back = await screen.findByTestId('composer');
    expect(back).toHaveAttribute('data-mode', 'reply');
    expect(back).toHaveAttribute('data-draft', 'sent-1');
    expect(back).toHaveAttribute('data-body', '<p>Works for me</p>');
    expect(back.closest('[data-reply-dock]')).not.toBeNull();
  });

  it('marks the message as answered after Undo and sending again, with another folder opened meanwhile', async () => {
    render(<MailApp />);
    await screen.findByTestId('reader', {}, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'reply' }));
    await screen.findByTestId('composer');
    // Another folder: the message answered is neither open nor listed.
    act(() => { useEmailStore.setState({ selectedMailbox: 'drafts', emails: [], selectedEmail: null } as never); });
    fireEvent.click(screen.getByRole('button', { name: 'composer send' }));
    const undo = await waitFor(() => {
      const toast = useToastStore.getState().toasts.find((t) => t.action);
      expect(toast).toBeTruthy();
      return toast!;
    });
    await act(async () => { undo.action!.onClick(); });
    expect(await screen.findByTestId('composer')).toHaveAttribute('data-draft', 'sent-1');

    vi.useFakeTimers();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'composer send' })); });
    expect(sendEmail).toHaveBeenCalledTimes(2);
    expect(markEmailKeyword).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    expect(markEmailKeyword).toHaveBeenCalledExactlyOnceWith(client, 'm1', '$answered', expect.objectContaining({ clientAccountId: 'login-a' }));
  });
});

describe('an undone reply taken into a window', () => {
  it('goes on with the message it answers, and where that is', async () => {
    useEmailStore.setState({ emails: [row('m1', 30, { sourceClientAccountId: 'login-a', sourceAccountId: 'team' })], selectedEmail: row('m1', 30, { sourceClientAccountId: 'login-a', sourceAccountId: 'team' }) } as never);
    render(<MailApp />);
    await screen.findByTestId('reader', {}, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'reply' }));
    await screen.findByTestId('composer');
    act(() => { useEmailStore.setState({ selectedMailbox: 'drafts', emails: [], selectedEmail: null } as never); });
    fireEvent.click(screen.getByRole('button', { name: 'composer send' }));
    const undo = await waitFor(() => useToastStore.getState().toasts.find((t) => t.action)!.action!);
    await act(async () => { undo.onClick(); });
    await waitFor(() => expect(screen.getByTestId('composer')).toHaveAttribute('data-draft', 'sent-1'));
    fireEvent.click(screen.getByRole('button', { name: 'pop out' }));
    expect(handOver).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      sourceEmailId: 'm1', sourceEmailSource: expect.objectContaining({ clientAccountId: 'login-a', accountId: 'team' }),
    }));
  });
});

describe('a quick reply saved as a draft after the reader moved on', () => {
  const clientB = { getAccountId: () => 'acc-b', createDraft: vi.fn() };
  beforeEach(() => {
    clientB.createDraft = vi.fn().mockResolvedValue('draft-b');
    client.createDraft = vi.fn().mockResolvedValue('draft-a');
    useAuthStore.setState({ getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' ? clientB : undefined) as never });
  });

  it('goes to Drafts of the login it was written under, as a reply, and hands back the draft', async () => {
    render(<MailApp />);
    await screen.findByTestId('reader', {}, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'save unsent reply' }));
    await waitFor(() => expect(savedReply.id).toBe('draft-b'));
    expect(client.createDraft).not.toHaveBeenCalled();
    const [to, subject, body, , , , , , , , , inReplyTo] = clientB.createDraft.mock.calls[0];
    expect(to).toEqual(['ben@example.org']);
    expect(subject).toMatch(/Plans$/);
    expect(body).toBe('Count me in');
    expect(inReplyTo).toEqual(['m1@example.org']);
  });

  it('never saves an empty or blank text', async () => {
    savedReply.text = ' \n\t ';
    render(<MailApp />);
    await screen.findByTestId('reader', {}, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'save unsent reply' }));
    await waitFor(() => expect(savedReply.id).toBeNull());
    expect(clientB.createDraft).not.toHaveBeenCalled();
    expect(client.createDraft).not.toHaveBeenCalled();
  });
});

// mail-p3 (p2-1 left over): after "Sent" the reply's card kept a scheduled
// clock for about 15 s, Scheduled counted 1, and the row's count lagged.
describe('a quick reply once the server has it', () => {
  it('shows no scheduled clock, counts in its row, and leaves Scheduled once its time has come', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    render(<MailApp />);
    const reader = await screen.findByTestId('reader', {}, { timeout: 5000 });
    await waitFor(() => expect(reader).toHaveTextContent('m0,m1'));
    // From the send on, the server's thread holds the reply, held as a submission.
    const sentCopy = row('sent-1', 40, { mailboxIds: { sent: true }, from: [{ name: 'Me', email: 'a@example.org' }] });
    client.getThread = vi.fn(async (threadId: string) => ({ id: threadId, emailIds: ['m0', 'm1', 'sent-1'] }));
    client.getSomeEmails = vi.fn(async (ids: string[]) => [row('m0', 0), row('m1', 30), sentCopy].filter((e) => ids.includes(e.id)));
    const sendAt = () => new Date(Date.now() + 5000).toISOString();
    useEmailStore.setState({
      scheduledSubmissionByEmailId: new Map([['login-a|acc|sent-1', { submissionId: 'sub-1', sendAt: sendAt(), identityId: 'i', undoStatus: 'pending' }]]),
    } as never);

    fireEvent.click(screen.getByRole('button', { name: 'quick send' }));
    await waitFor(() => expect(reader).toHaveTextContent('m0,m1,sent-1'));
    // The read-back two seconds later finds the server copy.
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    await waitFor(() => expect(client.getThread).toHaveBeenCalled());
    await waitFor(() => expect(useEmailStore.getState().threadEmailCounts.get(threadKeyFor(row('m1', 30)))).toBe(3));
    expect(screen.getByTestId('reader-scheduled')).toHaveTextContent(/^$/);

    // The Undo window is over and the send time has passed, but the server
    // still lists the submission for a moment.
    act(() => {
      useEmailStore.setState({
        pendingUndoSend: null,
        scheduledTotal: 1,
        scheduledSubmissionByEmailId: new Map([['login-a|acc|sent-1', { submissionId: 'sub-1', sendAt: new Date(Date.now() - 1000).toISOString(), identityId: 'i', undoStatus: 'pending' }]]),
      } as never);
    });
    await waitFor(() => expect(screen.getByTestId('sidebar-counts')).toHaveTextContent('scheduled 0'));
  });
});

it('removes the echo and stops the reply clock even if the draft restore has no answer', async () => {
  const { SendCancelledCleanupError } = await import('@/lib/send-failure-message');
  cancelUndoSend.mockRejectedValue(new SendCancelledCleanupError('restore', new Error('no answer')));
  render(<MailApp />);
  const reader = await screen.findByTestId('reader', {}, { timeout: 5000 });
  await waitFor(() => expect(reader).toHaveTextContent('m0,m1'));
  vi.useFakeTimers();
  try {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'quick send' })); });
    expect(reader).toHaveTextContent('sent-1');
    const undo = useToastStore.getState().toasts.find(t => t.action)!;
    await act(async () => { undo.action!.onClick(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(7000); });
    expect(markEmailKeyword).not.toHaveBeenCalled();
    expect(reader).not.toHaveTextContent('sent-1');
    expect(useToastStore.getState().toasts.some(t => t.title === 'compose_send.sent')).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it('retires the old reply timer when Send now puts the hold back under a new id', async () => {
  const { RescheduleRestoredError } = await import('@/lib/jmap/reschedule-error');
  const rescheduleEmailSubmission = vi.fn().mockRejectedValue(new RescheduleRestoredError('refused', 'sub-2', new Date(Date.now() + 30000).toISOString()));
  Object.assign(useAuthStore.getState().client!, { rescheduleEmailSubmission });
  render(<MailApp />);
  const reader = await screen.findByTestId('reader', {}, { timeout: 5000 });
  await waitFor(() => expect(reader).toHaveTextContent('m0,m1'));
  vi.useFakeTimers();
  try {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'quick send' })); });
    const first = useToastStore.getState().toasts.find(t => t.secondaryAction)!;
    await act(async () => { first.secondaryAction!.onClick(); });
    const second = useToastStore.getState().toasts.find(t => t.secondaryAction && t.id !== first.id)!;
    await act(async () => { second.action!.onClick(); });
    expect(cancelUndoSend).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ submissionId: 'sub-2' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(35000); });
    expect(markEmailKeyword).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
