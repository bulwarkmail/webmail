import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { mailOrigin, markOrigin } from '@/lib/mail-origin';
import { saveQuickReplyDraft } from '@/lib/outgoing/quick-reply-envelope';

// Drafts reopen where people look for them (compose-p2-6, compose-p2-8):
// a click on a draft opens it in the composer, and Reply on a message with a
// reply draft opens that draft instead of starting a second one.

const DRAFT_ROW = vi.hoisted(() => ({
  id: 'd1', threadId: 't1', mailboxIds: { drafts: true }, keywords: { $seen: true, $draft: true },
  from: [{ email: 'a@example.org' }], to: [{ email: 'ann@example.org' }],
  subject: 'Re: Plans', receivedAt: '2026-11-02T10:00:00Z', preview: 'my answer', size: 10, hasAttachment: false,
}));

vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/layout/sidebar', () => ({ Sidebar: () => null }));
vi.mock('@/components/email/email-composer', () => ({
  EmailComposer: ({ mode, initialData }: { mode: string; initialData?: { draftId?: string; to?: string; draftLocalAccountId?: string; draftAccountId?: string; answers?: { emailId: string } } | null }) => (
    <div data-testid="stub-composer" data-mode={mode} data-login={initialData?.draftLocalAccountId} data-account={initialData?.draftAccountId} data-to={initialData?.to} data-draft={initialData?.draftId ?? ''} data-answers={initialData?.answers?.emailId}>stub composer</div>
  ),
}));
vi.mock('@/components/search/mv-search-form', () => ({ MvSearchForm: () => null }));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ onReply, onEditDraft, onOpenQuickReplyDraft, replyDraft }: { onReply: () => void; onEditDraft?: () => void; onOpenQuickReplyDraft?: (id: string, login: string, answers: unknown) => void; replyDraft?: { preview?: string; onEdit: () => void } | null }) => (
    <div data-testid="viewer">
      message viewer
      <button onClick={() => onReply()}>stub reply</button>
      <button onClick={() => onEditDraft?.()}>stub edit draft</button>
      <button onClick={() => onOpenQuickReplyDraft?.('qr1', 'login-a', { emailId: 'm1', keyword: '$answered', login: 'login-a' })}>stub open quick reply</button>
      {replyDraft && <button onClick={replyDraft.onEdit}>stub reply draft: {replyDraft.preview}</button>}
    </div>
  ),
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
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }),
  useMediaQuery: () => false,
  useIsDesktop: () => true,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));
vi.mock('@/components/email/email-list', () => ({
  EmailList: ({ emails, onEmailSelect, onReply, onReplyAll }: { onReplyAll: (email: unknown) => void; emails: unknown[]; onEmailSelect: (email: unknown) => void; onReply: (email: unknown) => void }) => (
    <>
      <button onClick={() => onEmailSelect(DRAFT_ROW)}>stub draft row</button>
      <button onClick={() => onEmailSelect(emails[0])}>stub first row</button>
      <button onClick={() => onReply(emails[0])}>stub row reply</button>
      <button onClick={() => onReplyAll(emails[0])}>stub row reply all</button>
    </>
  ),
}));

const { MailApp } = await import('../mail-app');

const inbox = { id: 'inbox', name: 'Inbox', role: 'inbox', totalEmails: 0, unreadEmails: 0 } as Mailbox;
const drafts = { id: 'drafts', name: 'Drafts', role: 'drafts', totalEmails: 1, unreadEmails: 0 } as Mailbox;
const MESSAGE = {
  id: 'm1', threadId: 't1', mailboxIds: { inbox: true }, keywords: { $seen: true },
  from: [{ name: 'Ann', email: 'ann@example.org' }], to: [{ email: 'a@example.org' }],
  subject: 'Plans', receivedAt: '2026-11-01T10:00:00Z', preview: 'Hi', size: 10,
  hasAttachment: false, textBody: [], htmlBody: [], bodyValues: {}, messageId: ['plans@example.org'],
} as never;
const FULL_DRAFT = {
  ...DRAFT_ROW, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [], bodyValues: { 1: { value: 'my answer' } },
  inReplyTo: ['plans@example.org'],
};

type Client = Record<string, unknown> & { getEmail: ReturnType<typeof vi.fn> };
let client: Client;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  client = {
    getAccountId: () => 'acc', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getEmail: vi.fn(async (id: string) => (id === 'd1' ? { ...FULL_DRAFT } : null)),
    getThread: vi.fn(async () => ({ id: 't1', emailIds: ['m1', 'd1'] })),
    getSomeEmails: vi.fn(async () => [{ ...(MESSAGE as object) }, { ...DRAFT_ROW }]),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: () => client as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, interfaceLayout: 'default', mailLayout: 'split' } as never);
  useEmailStore.setState({
    emails: [MESSAGE], selectedEmail: MESSAGE, selectedMailbox: 'inbox', selectedKeyword: null, mailboxes: [inbox, drafts],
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

describe('a draft in the list (compose-p2-8)', () => {
  it('opens in the composer on a click', async () => {
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub draft row'));
    const composer = await screen.findByTestId('stub-composer');
    expect(composer).toHaveAttribute('data-draft', 'd1');
    expect(composer).toHaveAttribute('data-mode', 'compose');
  });

  it('is read where its row was, when another folder was opened before the click', async () => {
    client.getServerUrl = () => 'https://mail.example';
    const row = markOrigin({ ...DRAFT_ROW }, mailOrigin('https://mail.example', 'acc', 'acc'));
    const other = { ...drafts, id: 'team:drafts', originalId: 'drafts', isShared: true, accountId: 'team' };
    useEmailStore.setState({ mailboxes: [inbox, drafts, other], selectedMailbox: 'team:drafts', emails: [row], selectedEmail: null } as never);
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub first row'));
    await screen.findByTestId('stub-composer');
    expect(client.getEmail.mock.calls.map(([id, account]) => [id, account])).toEqual([['d1', undefined]]);
  });

  // A link opens it beside a list it is not in. The composer goes on in the login it is given.
  it('is edited where it was read, whatever folder is open', async () => {
    client.getServerUrl = () => 'https://mail.example';
    const theirs = { ...client, getServerUrl: () => 'https://other.example' };
    useAuthStore.setState({
      getClientForAccount: (id: string) => ({ 'login-a': client, 'login-b': theirs }[id]) as never,
      getAllConnectedClients: () => new Map([['login-a', client], ['login-b', theirs]]) as never,
    });
    const opened = markOrigin({ ...FULL_DRAFT }, mailOrigin('https://mail.example', 'acc', 'acc'));
    useEmailStore.setState({ viewingAccountId: 'login-b', accountMailboxes: { 'login-b': [inbox, drafts] }, emails: [], selectedEmail: opened } as never);
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub edit draft'));
    const composer = await screen.findByTestId('stub-composer');
    expect([composer.getAttribute('data-draft'), composer.getAttribute('data-login')]).toEqual(['d1', 'login-a']);
  });

  it('saved of a quick reply is opened where it was saved, and not at all when that is not known', async () => {
    client.resolveSendAccountId = vi.fn(async () => 'team');
    client.createDraft = vi.fn(async () => 'qr1');
    client.draftBlobIdOf = vi.fn(async () => 'qr1-blob');
    client.getEmail = vi.fn(async (id: string) => (id === 'qr1' ? { ...FULL_DRAFT, id, blobId: 'qr1-blob' } : null));
    const askedOf = () => client.getEmail.mock.calls.filter(([id]) => id === 'qr1').map(([, account]) => account);
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub open quick reply'));
    await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(1));
    expect(askedOf()).toEqual([]);

    await saveQuickReplyDraft({ client: client as never, email: MESSAGE, identities: [], body: 'Yes', replyPrefix: 'Re:' });
    fireEvent.click(screen.getByText('stub open quick reply'));
    const composer = await screen.findByTestId('stub-composer');
    expect(composer.getAttribute('data-account')).toBe('team');
    expect(composer.getAttribute('data-answers')).toBe('m1');
    expect(askedOf()).toEqual(['team']);
  });

  it('says so when the draft cannot be loaded', async () => {
    // As the real client: null, unless asked to throw.
    client.getEmail = vi.fn(async (_id: string, _account?: string, options?: { throwOnError?: boolean }) => {
      if (options?.throwOnError) throw new Error('offline');
      return null;
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub draft row'));
    await waitFor(() => expect(useToastStore.getState().toasts.map((toast) => toast.title)).toContain('desktopUi.restore.unavailable_title'));
    expect(screen.queryByTestId('stub-composer')).toBeNull();
  });
});

describe('a message with a reply draft (compose-p2-6)', () => {
  it('opens that draft on Reply instead of a new reply', async () => {
    render(<MailApp />);
    await screen.findByText('stub reply draft: my answer');
    fireEvent.click(screen.getByText('stub reply'));
    await waitFor(() => expect(screen.getByTestId('stub-composer')).toHaveAttribute('data-draft', 'd1'));
    // Under the message it answers, as a new reply is, not over it.
    expect(screen.getByTestId('stub-composer').closest('[data-reply-dock]')).not.toBeNull();
  });

  it('opens it from the menu of a row too, which has no Message-ID', async () => {
    const { messageId: _none, ...listRow } = MESSAGE as unknown as Record<string, unknown>;
    useEmailStore.setState({ emails: [listRow], selectedEmail: null } as never);
    client.getEmail = vi.fn(async (id: string) => (id === 'd1' ? { ...FULL_DRAFT } : id === 'm1' ? { ...(MESSAGE as object) } : null));
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub row reply'));
    await waitFor(() => expect(screen.getByTestId('stub-composer')).toHaveAttribute('data-draft', 'd1'));
  });

  it('resumes Reply all with the fetched Reply-To and body from a list row', async () => {
    const row = { ...(MESSAGE as object), messageId: undefined, bodyValues: undefined, sourceClientAccountId: 'login-a', sourceAccountId: 'acc' };
    useEmailStore.setState({ emails: [row], selectedEmail: null } as never);
    const full = { ...(MESSAGE as object), replyTo: [{ email: 'list@example.org' }] };
    client.getEmail = vi.fn(async (id: string) => id === 'd1' ? { ...FULL_DRAFT, to: [] } : full);
    render(<MailApp />);
    fireEvent.click(await screen.findByText('stub row reply all'));
    const composer = await screen.findByTestId('stub-composer');
    expect(composer.getAttribute('data-to')).toContain('list@example.org');
    expect(useEmailStore.getState().selectedEmail).toMatchObject({ bodyValues: {}, sourceAccountId: 'acc' });
  });

  it('starts a new reply when the conversation has no reply to this message', async () => {
    client.getEmail = vi.fn(async (id: string) => (id === 'd1' ? { ...FULL_DRAFT, inReplyTo: ['other@example.org'] } : null));
    render(<MailApp />);
    await waitFor(() => expect(client.getEmail).toHaveBeenCalled());
    expect(screen.queryByText(/stub reply draft/)).toBeNull();
    fireEvent.click(screen.getByText('stub reply'));
    await waitFor(() => expect(screen.getByTestId('stub-composer')).toHaveAttribute('data-mode', 'reply'));
    expect(screen.getByTestId('stub-composer')).toHaveAttribute('data-draft', '');
  });
});
