import { draftMethods } from '@/lib/__tests__/helpers/draft-methods';
import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { usePolicyStore } from '@/stores/policy-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { forgetEmailPrefetches } from '@/lib/email-prefetch';
import { threadKeyFor } from '@/lib/thread-utils';

// compose-p3-2: the composer's bin on a resumed reply draft deleted the
// draft once Undo was over, but the "Draft" card under the message came
// back as the composer closed and stayed after the delete. Its Edit opened
// the deleted text, and closing that saved it as a new draft.

type ComposerProps = {
  mode: string;
  initialData?: Record<string, unknown> | null;
  onClose: () => void;
  onDiscardDraft?: (draftId: string, where?: Record<string, unknown>) => void;
  onDiscardStarted?: (draftId: string) => void;
  onRestoreDiscarded?: (data: Record<string, unknown>) => void;
  onSend?: (data: unknown) => Promise<unknown>;
  requestCloseRef?: { current: unknown };
};

const server = vi.hoisted(() => ({
  drafts: [] as Array<Record<string, unknown>>,
  composer: null as null | ComposerProps,
  /** The composer saves before it closes: the test says when it is done (onClose). */
  savesFirst: false,
  afterClose: null as null | (() => void),
}));

vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/layout/sidebar', () => ({ Sidebar: () => null }));
vi.mock('@/components/email/email-composer', () => ({
  EmailComposer: (props: ComposerProps) => {
    server.composer = props;
    // With the drawing: a click right after it would close a composer that saves first.
    React.useLayoutEffect(() => {
      const ref = props.requestCloseRef;
      if (!ref || !server.savesFirst) return;
      ref.current = (afterClose?: () => void) => { server.afterClose = afterClose ?? null; };
      return () => { ref.current = null; };
    });
    return (
      <div
        data-testid="stub-composer" data-mode={props.mode} data-draft={String(props.initialData?.draftId ?? '')}
        data-to={String(props.initialData?.to ?? '')} data-cc={String(props.initialData?.cc ?? '')} data-kind={String(props.initialData?.kind ?? '')}
      >stub composer</div>
    );
  },
}));
vi.mock('@/components/search/mv-search-form', () => ({ MvSearchForm: () => null }));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ onReply, onReplyAll, replyDraft, mvInlineComposer }: { onReply: () => void; onReplyAll: (arg?: unknown) => void; replyDraft?: { onEdit: () => void; onDiscard: () => void } | null; mvInlineComposer?: React.ReactNode }) => (
    <div data-testid="viewer">
      {mvInlineComposer}
      <button onClick={() => onReply()}>stub reply</button>
      {/* As the reader's buttons did: the click event reaches the host. */}
      <button onClick={(event) => onReplyAll(event)}>stub reply all</button>
      {replyDraft && <button data-testid="reply-draft-edit" onClick={replyDraft.onEdit}>edit draft</button>}
      {replyDraft && <button onClick={replyDraft.onDiscard}>stub discard row</button>}
    </div>
  ),
}));
vi.mock('@/lib/reply-drafts', () => ({
  messageIdsOf: (email: { messageId?: string[] }) => email.messageId ?? [],
  threadDrafts: async (client: { getThread: (id: string) => Promise<unknown> }, threadId: string) => {
    await client.getThread(threadId);
    return threadId === 't1' ? server.drafts : [];
  },
  // As the real one: a draft that has been replaced is no longer there to read.
  findReplyDraft: async (drafts: Array<{ id: string }>) => drafts.find(({ id }) => server.drafts.some((d) => d.id === id)) ?? null,
}));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/layout/mobile-header', () => ({ MobileHeader: () => null }));
vi.mock('@/components/layout/mv-side-panel', () => ({ MvSidePanel: () => null }));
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
const device = vi.hoisted(() => ({ isMobile: false }));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: device.isMobile, isTablet: false, isDesktop: !device.isMobile }),
  useMediaQuery: () => false,
  useIsDesktop: () => true,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));
vi.mock('@/components/email/email-list', () => ({
  EmailList: ({ emails, onEmailSelect }: { emails: Array<{ id: string }>; onEmailSelect: (email: { id: string }) => void }) => (
    <>{emails.map((email) => <button key={email.id} onClick={() => onEmailSelect(email)}>{`row ${email.id}`}</button>)}</>
  ),
}));

const { MailApp } = await import('../mail-app');

const inbox = { id: 'inbox', name: 'Inbox', role: 'inbox', totalEmails: 0, unreadEmails: 0 } as Mailbox;
const MESSAGE = {
  id: 'm1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true }, messageId: ['m1@example.org'],
  from: [{ name: 'Ann', email: 'ann@example.org' }], to: [{ email: 'a@example.org' }, { name: 'Carol', email: 'carol@example.org' }],
  cc: [{ name: 'Dave', email: 'dave@example.org' }],
  subject: 'Plans', receivedAt: '2026-11-01T10:00:00Z', preview: 'Hi', size: 10,
  hasAttachment: false, textBody: [], htmlBody: [], bodyValues: {},
} as never;
const OTHER = { ...(MESSAGE as object), id: 'm2', threadId: 't2', messageId: ['m2@example.org'], subject: 'Other' } as never;
const DRAFT = {
  id: 'd1', threadId: 't1', mailboxIds: { drafts: true }, keywords: { $draft: true }, inReplyTo: ['m1@example.org'],
  from: [{ email: 'a@example.org' }], to: [{ name: 'Ann', email: 'ann@example.org' }],
  subject: 'Re: Plans', receivedAt: '2026-11-01T11:00:00Z', preview: 'My answer', size: 10,
  hasAttachment: false, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [], bodyValues: { '1': { value: 'My answer' } },
};

const deleteEmail = vi.fn(async (id: string) => { server.drafts = server.drafts.filter((d) => d.id !== id); });

const getThread = vi.fn(async (id: string) => ({ emailIds: id === 't1' ? ['m1', ...server.drafts.map((d) => d.id)] : ['m2'] }));
const getEmail = vi.fn(async (id: string): Promise<unknown> => (
  id === 'm1' ? { ...(MESSAGE as object) } : id === 'm2' ? { ...(OTHER as object) } : server.drafts.find((d) => d.id === id) ?? null));

beforeEach(() => {
  getThread.mockClear();
  server.drafts = [];
  server.composer = null;
  server.savesFirst = false;
  server.afterClose = null;
  deleteEmail.mockClear();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  // Its answer could come after the test's window is gone.
  usePolicyStore.setState({ fetchPolicy: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  const client = {
    getAccountId: () => 'acc', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getEmail,
    deleteEmail, ...draftMethods(deleteEmail),
    getThread,
    getSomeEmails: async () => [MESSAGE, ...server.drafts],
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: () => client as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, interfaceLayout: 'default', mailLayout: 'split' } as never);
  useEmailStore.setState({
    emails: [MESSAGE], selectedEmail: MESSAGE, selectedMailbox: 'inbox', selectedKeyword: null, mailboxes: [inbox],
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', isAdvancedSearchOpen: false,
    selectedEmailKeys: new Set(), unreadSection: null,
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
  } as never);
  useToastStore.getState().clearToasts();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useToastStore.getState().clearToasts();
});

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const composerDraft = () => screen.getByTestId('stub-composer').getAttribute('data-draft');

/** A reply typed and closed: its draft is saved and the card shows. Then Edit resumes it. */
async function resumedReplyDraft() {
  render(<MailApp />);
  fireEvent.click(await screen.findByText('stub reply'));
  await screen.findByTestId('stub-composer');
  server.drafts = [DRAFT];
  act(() => server.composer!.onClose());
  fireEvent.click(await screen.findByTestId('reply-draft-edit'));
  await waitFor(() => expect(composerDraft()).toBe('d1'));
}

/** The composer's bin: it says it started a discard and closes; the delete waits for Undo. */
function bin() {
  const composer = server.composer!;
  act(() => {
    composer.onDiscardStarted?.('d1');
    composer.onClose();
  });
  return composer;
}

describe('the bin on a resumed reply draft (compose-p3-2)', () => {
  it('takes the card away at once and keeps it away after the delete', async () => {
    await resumedReplyDraft();
    const composer = bin();
    await settle();
    expect(screen.queryByTestId('stub-composer')).toBeNull();
    // The draft is still on the server while Undo is offered: no card.
    expect(screen.queryByTestId('reply-draft-edit')).toBeNull();

    // Undo is over: the draft goes, and the card stays away.
    act(() => composer.onDiscardDraft?.('d1', { accountId: 'acc', localAccountId: 'login-a', blobId: 'blob-d1' }));
    await waitFor(() => expect(deleteEmail).toHaveBeenCalledWith('d1', 'acc'));
    await settle();
    expect(screen.queryByTestId('reply-draft-edit')).toBeNull();
    // Reply starts a new reply, not the deleted draft.
    fireEvent.click(screen.getByText('stub reply'));
    await waitFor(() => expect(screen.getByTestId('stub-composer').getAttribute('data-mode')).toBe('reply'));
    expect(composerDraft()).toBe('');
  });

  it('brings the draft and its card back with Undo', async () => {
    await resumedReplyDraft();
    const composer = bin();
    await settle();
    expect(screen.queryByTestId('reply-draft-edit')).toBeNull();

    act(() => composer.onRestoreDiscarded?.({ to: 'ann@example.org', cc: '', bcc: '', subject: 'Re: Plans', body: 'My answer', mode: 'reply', draftId: 'd1' }));
    await waitFor(() => expect(composerDraft()).toBe('d1'));
    act(() => server.composer!.onClose());
    expect(await screen.findByTestId('reply-draft-edit')).toBeTruthy();
    expect(deleteEmail).not.toHaveBeenCalled();
  });
});

// compose-p3-3: Reply all on a message with a reply draft opened an empty
// reply beside it; closing that left a second draft.
describe('Reply all on a message with a reply draft (compose-p3-3)', () => {
  it('resumes the draft and adds the others Reply all writes to', async () => {
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub reply'));
    await screen.findByTestId('stub-composer');
    server.drafts = [DRAFT];
    act(() => server.composer!.onClose());
    await screen.findByTestId('reply-draft-edit');

    fireEvent.click(screen.getByText('stub reply all'));
    await waitFor(() => expect(composerDraft()).toBe('d1'));
    const composer = screen.getByTestId('stub-composer');
    expect(composer.getAttribute('data-to')).toBe('Ann <ann@example.org>, Carol <carol@example.org>');
    expect(composer.getAttribute('data-cc')).toBe('Dave <dave@example.org>');
    expect(composer.getAttribute('data-kind')).toBe('replyAll');
  });
});

// #2022: r started a new reply next to the draft the Reply button opens.
describe('the r shortcut on a message with a reply draft (#2022)', () => {
  it('opens the draft, as the Reply button does', async () => {
    server.drafts = [DRAFT];
    render(<MailApp />);
    // The draft is found after the message opened.
    expect(await screen.findByTestId('reply-draft-edit')).toBeTruthy();

    fireEvent.keyDown(document, { key: 'r' });
    await waitFor(() => expect(screen.getByTestId('stub-composer')).toBeTruthy());
    expect(composerDraft()).toBe('d1');
  });
});

// #1937: Mountain View left the reply draft out of the conversation and
// Reply started a second one.
describe('a reply draft in Mountain View (#1937)', () => {
  beforeEach(() => {
    useSettingsStore.setState({ interfaceLayout: 'mountain-view' } as never);
    server.drafts = [DRAFT];
  });

  it('shows the draft on its message, and Reply opens it in the conversation', async () => {
    render(<MailApp />);
    expect(await screen.findByTestId('reply-draft-edit')).toBeTruthy();

    fireEvent.click(screen.getByText('stub reply'));
    await waitFor(() => expect(composerDraft()).toBe('d1'));
    // In the conversation, as a new reply opens, not in a window over the list.
    expect(screen.getByTestId('stub-composer').closest('[data-testid="viewer"]')).not.toBeNull();
  });
});

// The conversation read less than 10 s ago is used again, so that going back
// and forth between messages asks for nothing. It names the draft from before
// the composer was open.
describe('the draft row on coming back to the message', () => {
  beforeEach(() => {
    forgetEmailPrefetches();
    useEmailStore.setState({ emails: [MESSAGE, OTHER], threadEmailCounts: new Map([[threadKeyFor(OTHER), 1]]) } as never);
  });
  const row = () => screen.queryByTestId('reply-draft-edit');
  const subjectOpen = () => useEmailStore.getState().selectedEmail?.id;
  const go = async (id: string) => {
    fireEvent.click(screen.getByText(`row ${id}`));
    await waitFor(() => expect(subjectOpen()).toBe(id));
    await settle();
  };
  const readsOfThread = () => getThread.mock.calls.filter(([id]) => id === 't1').length;
  const saved = (id: string) => { server.drafts = [{ ...DRAFT, id }]; };

  const finishClose = () => {
    const after = server.afterClose;
    server.afterClose = null;
    server.composer!.onClose();
    after?.();
  };

  it('is there with what was written on, and Reply opens that draft', async () => {
    server.savesFirst = true;
    saved('d1');
    render(<MailApp />);
    await go('m2');
    await go('m1');
    fireEvent.click(await screen.findByTestId('reply-draft-edit'));
    await waitFor(() => expect(composerDraft()).toBe('d1'));

    // Switching messages waits for the composer to save and close first, replacing the draft.
    fireEvent.click(screen.getByText('row m2'));
    saved('d2');
    act(() => finishClose());
    await waitFor(() => expect(subjectOpen()).toBe('m2'));
    await settle();
    await go('m1');
    expect(row()).not.toBeNull();
    // And again: once read, nothing is asked twice.
    await go('m2');
    await go('m1');
    expect(row()).not.toBeNull();
    fireEvent.click(screen.getByText('stub reply'));
    await waitFor(() => expect(composerDraft()).toBe('d2'));
  });

  it('is there when the save ends while the message is still on its way back', async () => {
    server.savesFirst = true;
    render(<MailApp />);
    await go('m2');
    await go('m1');
    fireEvent.click(screen.getByText('stub reply'));
    await screen.findByTestId('stub-composer');
    let arrive: () => void = () => {};
    getEmail.mockImplementationOnce(() => new Promise((resolve) => { arrive = () => resolve({ ...(MESSAGE as object) }); }));
    // Click m2 then m1 while the save is still in flight; m1 replaces m2 and opens once saved.
    fireEvent.click(screen.getByText('row m2'));
    fireEvent.click(screen.getByText('row m1'));
    await settle();
    saved('d1');
    act(() => finishClose());
    await act(async () => arrive());
    await waitFor(() => expect(subjectOpen()).toBe('m1'));
    expect(await screen.findByTestId('reply-draft-edit')).toBeTruthy();
  });

  it('does not come back after a send', async () => {
    saved('d1');
    let goesOut: () => void = () => {};
    const sent = vi.fn(() => new Promise((resolve) => { goesOut = () => { server.drafts = []; resolve({ scheduled: false, emailId: 's1' }); }; }));
    useEmailStore.setState({ sendEmail: sent } as never);
    render(<MailApp />);
    fireEvent.click(await screen.findByTestId('reply-draft-edit'));
    await waitFor(() => expect(composerDraft()).toBe('d1'));
    const composer = server.composer!;
    act(() => { void composer.onSend?.({ to: ['ann@example.org'], cc: [], bcc: [], subject: 'Re: Plans', body: 'x' }); });
    await waitFor(() => expect(sent).toHaveBeenCalled());
    // The server has it only once the other message is open.
    await go('m2');
    await act(async () => goesOut());
    await go('m1');
    expect(row()).toBeNull();
  });

  it('stays away while the Undo of its own Discard is offered, and after it', async () => {
    saved('d1');
    render(<MailApp />);
    await screen.findByTestId('reply-draft-edit');
    fireEvent.click(screen.getByText('stub discard row'));
    await go('m2');
    await go('m1');
    expect(row()).toBeNull();
    act(() => useToastStore.getState().toasts.find(({ title }) => title === 'draft_discarded')!.action!.onClick());
    await waitFor(() => expect(row()).not.toBeNull());
  });

  it('costs no request on going back and forth, and one reading after a composer closed', async () => {
    render(<MailApp />);
    await go('m2');
    await go('m1');
    const before = readsOfThread();
    await go('m2');
    await go('m1');
    expect(readsOfThread()).toBe(before);

    server.savesFirst = true;
    fireEvent.click(screen.getByText('stub reply'));
    await screen.findByTestId('stub-composer');
    fireEvent.click(screen.getByText('row m2'));
    saved('d1');
    // The message can open in the same millisecond.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    act(() => finishClose());
    await waitFor(() => expect(subjectOpen()).toBe('m2'));
    await settle();
    await go('m1');
    clock.mockRestore();
    expect(readsOfThread()).toBe(before + 1);
    await go('m2');
    await go('m1');
    expect(readsOfThread()).toBe(before + 1);
    expect(row()).not.toBeNull();
  });
});

// #2538: the draft was looked for only in a conversation the reader had loaded.
describe('a reply draft where the reader shows the message alone', () => {
  const alone = (name: string) => {
    device.isMobile = name.startsWith('a phone');
    useSettingsStore.setState({ showConversationInReader: false, interfaceLayout: name.endsWith('Mountain View') ? 'mountain-view' : 'default' } as never);
  };
  beforeEach(() => {
    forgetEmailPrefetches();
    useEmailStore.setState({ emails: [MESSAGE, OTHER] } as never);
    server.drafts = [DRAFT];
  });
  afterEach(() => {
    device.isMobile = false;
    useSettingsStore.setState({ showConversationInReader: true } as never);
  });

  it.each(['a phone', 'a phone in Mountain View', '"Show the whole conversation" off, as in Bolt'])('shows it and opens it on Reply: %s', async (name) => {
    alone(name);
    render(<MailApp />);
    expect(await screen.findByTestId('reply-draft-edit')).toBeTruthy();
    fireEvent.click(screen.getByText('stub reply'));
    await waitFor(() => expect(composerDraft()).toBe('d1'));
  });

  it('keeps identical message ids in different shared accounts apart', async () => {
    alone('Bolt');
    const inAccount = (sourceAccountId: string) => ({ ...(MESSAGE as object), sourceClientAccountId: 'login-a', sourceAccountId });
    useEmailStore.setState({ selectedEmail: inAccount('owner-a') } as never);
    render(<MailApp />);
    await screen.findByTestId('reply-draft-edit');
    server.drafts = [];
    act(() => useEmailStore.setState({ selectedEmail: inAccount('owner-b') } as never));
    await settle();
    expect(screen.queryByTestId('reply-draft-edit')).toBeNull();
    fireEvent.click(screen.getByText('stub reply'));
    await waitFor(() => expect(composerDraft()).toBe(''));
  });

  it('checks a stale desktop count on open and reuses the result on Reply', async () => {
    useSettingsStore.setState({ showConversationInReader: true, interfaceLayout: 'default' });
    useEmailStore.setState({ selectedEmail: null, threadEmailCounts: new Map([[threadKeyFor(MESSAGE), 1]]) });
    render(<MailApp />);
    fireEvent.click(await screen.findByText('row m1'));
    expect(await screen.findByTestId('reply-draft-edit')).toBeTruthy();
    fireEvent.click(screen.getByText('stub reply'));
    await waitFor(() => expect(composerDraft()).toBe('d1'));
    expect(getThread).toHaveBeenCalledTimes(1);
  });

  it('finds a reply saved after the Mountain View phone list counted one message', async () => {
    device.isMobile = true;
    useSettingsStore.setState({ showConversationInReader: true, interfaceLayout: 'mountain-view' });
    useEmailStore.setState({ selectedEmail: null, threadEmailCounts: new Map([[threadKeyFor(MESSAGE), 1]]) });
    render(<MailApp />);
    fireEvent.click(await screen.findByText('row m1'));
    expect(await screen.findByTestId('reply-draft-edit')).toBeTruthy();
    fireEvent.click(screen.getByText('stub reply'));
    await waitFor(() => expect(composerDraft()).toBe('d1'));
  });

  it('reads the drafts once on going back and forth', async () => {
    alone('Bolt');
    render(<MailApp />);
    await screen.findByTestId('reply-draft-edit');
    const reads = () => getThread.mock.calls.filter(([id]) => id === 't1').length;
    const before = reads();
    fireEvent.click(screen.getByText('row m2'));
    await waitFor(() => expect(useEmailStore.getState().selectedEmail?.id).toBe('m2'));
    await settle();
    fireEvent.click(screen.getByText('row m1'));
    expect(await screen.findByTestId('reply-draft-edit')).toBeTruthy();
    expect(reads()).toBe(before);
  });

  it.each([['Bolt', false], ['the conversation view', true]])('opens it when Reply is pressed before it was found: %s', async (_name, conversation) => {
    useSettingsStore.setState({ showConversationInReader: conversation } as never);
    let arrive: () => void = () => {};
    const waiting = new Promise<void>((resolve) => { arrive = resolve; });
    getThread.mockImplementation(async () => { await waiting; return { emailIds: ['m1', 'd1'] }; });
    try {
      render(<MailApp />);
      fireEvent.click(await screen.findByText('stub reply'));
      await settle();
      expect(screen.queryByTestId('stub-composer')).toBeNull();
      await act(async () => arrive());
      await waitFor(() => expect(composerDraft()).toBe('d1'));
    } finally {
      getThread.mockImplementation(async (id: string) => ({ emailIds: id === 't1' ? ['m1', ...server.drafts.map((d) => d.id)] : ['m2'] }));
    }
  });
});
