import React, { Suspense, lazy } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox, ThreadGroup } from '@/lib/jmap/types';
import { resetConfirmedGroups, useConfirmedGroups } from '@/lib/plugin-sandbox/account-kind';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useThemeStore } from '@/stores/theme-store';
import { useUIStore } from '@/stores/ui-store';
import { useIdentityStore } from '@/stores/identity-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { requestInternalMailto } from '@/lib/protocol-handlers/mailto';
import { EmbeddedContext } from '@/hooks/use-is-embedded';

// Every way the mail page opens its composer: which mode it opens in, with
// which draft and text, where it sits, and which pane a phone shows then.

const device = vi.hoisted(() => ({ current: { isMobile: false, isCompact: false } }));
const seen = vi.hoisted(() => ({
  composer: null as Record<string, unknown> | null,
  viewer: null as Record<string, unknown> | null,
  list: null as Record<string, unknown> | null,
  conversation: null as Record<string, unknown> | null,
}));

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
vi.mock('@/components/email/email-composer', () => ({
  EmailComposer: (props: Record<string, unknown>) => {
    seen.composer = props;
    return <div data-testid="composer" data-mode={String(props.mode)} data-docked={String(!!props.docked)} />;
  },
}));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: (props: Record<string, unknown>) => {
    seen.viewer = props;
    return <div data-testid="reader">{(props.email as Email | null)?.id ?? 'empty'}</div>;
  },
}));
vi.mock('@/components/email/thread-conversation-view', () => ({
  ThreadConversationView: (props: Record<string, unknown>) => {
    seen.conversation = props;
    return <div data-testid="conversation" />;
  },
}));
vi.mock('@/components/email/email-list', () => ({
  EmailList: (props: Record<string, unknown>) => {
    seen.list = props;
    return <div>message list</div>;
  },
}));
vi.mock('@/components/layout/sidebar', () => ({
  Sidebar: ({ onCompose }: { onCompose: () => void }) => <button onClick={onCompose}>stub compose</button>,
}));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/layout/mobile-header', () => ({ MobileHeader: () => null }));
vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/email/message-list-tabs', () => ({ useMessageListPanelProps: (id: string) => ({ id }), MessageListTabs: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({ useTour: () => ({ activeTour: null, registerStep: vi.fn() }) }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }) }));
vi.mock('@/hooks/use-identity-sync', () => ({ useIdentitySync: () => {} }));
const loginB = vi.hoisted(() => [{ id: 'b', email: 'b@example.org' }, { id: 'team', email: 'team@example.org' }]);
vi.mock('@/hooks/use-pro-multi-account-identities', () => ({
  useProMultiAccountIdentities: () => [], cachedIdentitiesForAccount: (login: string) => (login === 'login-b' ? loginB : undefined),
}));
vi.mock('@/hooks/use-pro-multi-account-mailboxes', () => ({ useProMultiAccountMailboxes: () => {} }));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => null, canWopiOpen: () => false }));
vi.mock('@/hooks/use-browser-navigation', () => ({ useBrowserNavigation: () => {} }));
vi.mock('@/hooks/use-media-query', () => ({
  useDeviceDetection: () => ({ ...device.current, isTablet: false, isDesktop: !device.current.isMobile }),
  useMediaQuery: () => false,
  useIsDesktop: () => !device.current.isMobile,
  atLeast: (px: number) => `(min-width: ${px}px)`,
  PHONE_BELOW: 768,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));

const { MailApp } = await import('../mail-app');

const inbox = { id: 'inbox', name: 'Inbox', role: 'inbox', totalEmails: 2, unreadEmails: 0 } as Mailbox;
const message = (id: string, minute: number): Email => ({
  id, threadId: `t-${id}`, blobId: `blob-${id}`, subject: `Subject ${id}`, size: 100,
  receivedAt: new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString(),
  from: [{ name: 'Ann', email: 'ann@example.org' }], to: [{ name: 'Me', email: 'me@example.org' }],
  cc: [{ name: 'Bo', email: 'bo@example.org' }],
  keywords: { $seen: true }, mailboxIds: { inbox: true }, bodyValues: {},
} as unknown as Email);

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  clearAllHooks();
  device.current = { isMobile: false, isCompact: false };
  seen.composer = null;
  seen.viewer = null;
  seen.list = null;
  seen.conversation = null;
  const client = {
    getAccountId: () => 'acc', getUsername: () => 'me@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getThreadEmails: vi.fn(async () => [message('m1', 30)]),
    getEmail: vi.fn(async (id: string) => message(id, 30)),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login', identities: [],
    getClientForAccount: () => client as never,
    getAllConnectedClients: () => new Map([['login', client]]) as never,
  });
  useSettingsStore.setState({
    enableUnifiedMailbox: false, interfaceLayout: 'default', mailLayout: 'split', sendDelaySeconds: 0,
    replyUnderMessage: true, disableThreading: true, proInterface: false,
  } as never);
  useUIStore.setState({ activeView: 'list', sidebarOpen: false });
  const emails = [message('m1', 30), message('m2', 20)];
  useEmailStore.setState({
    emails, selectedEmail: emails[0], selectedMailbox: inbox.id, mailboxes: [inbox],
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', selectedKeyword: null,
    selectedEmailKeys: new Set(),
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
    fetchEmailContent: vi.fn().mockResolvedValue(undefined),
  } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const composer = () => screen.findByTestId('composer', {}, { timeout: 5000 });
const viewer = async () => {
  await screen.findByTestId('reader', {}, { timeout: 5000 });
  return seen.viewer!;
};
type ReplyTo = { subject?: string; attachments?: unknown[]; sharedMailboxEmail?: string } | undefined;

describe.each([
  ['a computer', false],
  ['a phone', true],
])('opening the composer on %s', (_width, isMobile) => {
  beforeEach(() => {
    device.current = { isMobile, isCompact: false };
    if (isMobile) useEmailStore.setState({ selectedEmail: null } as never);
  });
  const shownPane = () => useUIStore.getState().activeView;
  const openReader = async () => {
    if (isMobile) {
      const m1 = useEmailStore.getState().emails[0];
      act(() => { useEmailStore.setState({ selectedEmail: m1 } as never); useUIStore.setState({ activeView: 'viewer' }); });
    }
    return viewer();
  };

  it('opens a new message from Compose', async () => {
    render(<MailApp />);
    fireEvent.click(screen.getByRole('button', { name: 'stub compose' }));
    const node = await composer();
    expect(node.dataset.mode).toBe('compose');
    expect(seen.composer?.initialData).toBeNull();
    expect(seen.composer?.initialDraftText).toBe('');
    expect(node.dataset.docked).toBe('false');
    expect(shownPane()).toBe(isMobile ? 'viewer' : 'list');
  });

  it('opens a reply to the open message', async () => {
    render(<MailApp />);
    const props = await openReader();
    await act(async () => { await (props.onReply as (text?: string) => Promise<void>)(); });
    const node = await composer();
    expect(node.dataset.mode).toBe('reply');
    expect((seen.composer?.replyTo as ReplyTo)?.subject).toBe('Subject m1');
    expect(seen.composer?.initialData).toBeNull();
    expect(seen.composer?.initialDraftText).toBe('');
    expect(seen.composer?.sourceEmailId).toBe('m1');
    // On a computer a reply docks under the message it answers.
    expect(node.dataset.docked).toBe(String(!isMobile));
    expect(shownPane()).toBe(isMobile ? 'viewer' : 'list');
  });

  it('opens a reply with the text it was given', async () => {
    render(<MailApp />);
    const props = await openReader();
    await act(async () => { await (props.onReply as (text?: string) => Promise<void>)('Thanks!'); });
    await composer();
    expect(seen.composer?.initialDraftText).toBe('Thanks!');
  });

  it('opens a reply to all', async () => {
    render(<MailApp />);
    const props = await openReader();
    await act(async () => { await (props.onReplyAll as () => Promise<void>)(); });
    const node = await composer();
    expect(node.dataset.mode).toBe('replyAll');
    expect((seen.composer?.replyTo as ReplyTo)?.subject).toBe('Subject m1');
    expect(seen.composer?.initialDraftText).toBe('');
    expect(shownPane()).toBe(isMobile ? 'viewer' : 'list');
  });

  it('opens a reply that takes the attachments along, and the next one without them (#2264)', async () => {
    render(<MailApp />);
    const props = await openReader();
    await act(async () => { await (props.onReplyWithAttachments as (all: boolean) => Promise<void>)(true); });
    expect((await composer()).dataset.mode).toBe('replyAll');
    expect(seen.composer?.replyTo).toEqual(expect.objectContaining({ attachOriginals: true, sourceClientAccountId: 'login' }));
    await act(async () => { await (props.onReply as () => Promise<void>)(); });
    await waitFor(() => expect(seen.composer?.mode).toBe('reply'));
    expect(seen.composer?.replyTo).not.toHaveProperty('attachOriginals');
  });

  it('opens a forward', async () => {
    render(<MailApp />);
    const props = await openReader();
    await act(async () => { await (props.onForward as () => Promise<void>)(); });
    const node = await composer();
    expect(node.dataset.mode).toBe('forward');
    expect((seen.composer?.replyTo as ReplyTo)?.subject).toBe('Subject m1');
    expect(seen.composer?.initialData).toBeNull();
    expect(shownPane()).toBe(isMobile ? 'viewer' : 'list');
  });

  it('opens a forward with the message attached', async () => {
    render(<MailApp />);
    const props = await openReader();
    const m1 = useEmailStore.getState().emails[0];
    await act(async () => { await (props.onForwardAsAttachment as (e: Email) => Promise<void>)(m1); });
    const node = await composer();
    expect(node.dataset.mode).toBe('forward');
    const draft = seen.composer?.initialData as { mode: string; subject: string; body: string; replyTo: ReplyTo };
    expect(draft.mode).toBe('forward');
    expect(draft.subject).toContain('Subject m1');
    expect(draft.body).toBe('');
    expect(draft.replyTo?.attachments).toHaveLength(1);
    expect(shownPane()).toBe(isMobile ? 'viewer' : 'list');
  });

  it('opens a draft for a mailto: link', async () => {
    render(<MailApp />);
    await screen.findByText('message list', {}, { timeout: 5000 });
    act(() => { requestInternalMailto('mailto:bob@example.org?subject=Hi'); });
    const node = await composer();
    expect(node.dataset.mode).toBe('compose');
    expect(seen.composer?.initialData).toEqual(expect.objectContaining({ to: 'bob@example.org', subject: 'Hi' }));
    expect(shownPane()).toBe(isMobile ? 'viewer' : 'list');
  });
});

describe("the empty reading pane's Compose", () => {
  it('opens a new message, as the sidebar does', async () => {
    useEmailStore.setState({ selectedEmail: null } as never);
    render(<MailApp />);
    const props = await viewer();
    expect(props.email).toBeNull();
    act(() => { (props.onCompose as () => void)(); });
    const node = await composer();
    expect(node.dataset.mode).toBe('compose');
    expect(seen.composer?.initialData).toBeNull();
    expect(seen.composer?.initialDraftText).toBe('');
    expect(node.dataset.docked).toBe('false');
  });
});

describe("a list row's Reply, Reply all and Forward", () => {
  it.each([
    ['onReply', 'reply'],
    ['onReplyAll', 'replyAll'],
    ['onForward', 'forward'],
  ])('%s answers that row, not the message open beside it', async (handler, mode) => {
    render(<MailApp />);
    await viewer();
    const m2 = useEmailStore.getState().emails[1];
    await act(async () => { (seen.list![handler] as (e: Email) => void)(m2); });
    const node = await composer();
    await waitFor(() => expect(seen.composer?.sourceEmailId).toBe('m2'));
    expect(node.dataset.mode).toBe(mode);
    expect(useEmailStore.getState().selectedEmail?.id).toBe('m2');
    expect((seen.composer?.replyTo as ReplyTo)?.subject).toBe('Subject m2');
  });
});

describe('a Reply, Reply all or Forward started before the message is open in full', () => {
  type Quoted = { replyToAddresses?: unknown; body?: string };
  // A web form's mail: sent from one of the user's own addresses, with the
  // visitor in Reply-To. The list row has neither the Reply-To nor the body.
  const row = (): Email => {
    const { bodyValues: _body, ...rest } = {
      ...message('m2', 20),
      from: [{ name: 'Form', email: 'me@example.org' }],
      to: [{ name: 'Me', email: 'me@example.org' }],
      preview: 'Hello, I would like to book a cour',
    } as Email;
    return rest as Email;
  };
  const full = (): Email => ({
    ...row(),
    replyTo: [{ name: 'Visitor', email: 'visitor@example.net' }],
    textBody: [{ partId: '1', type: 'text/plain' }],
    bodyValues: { 1: { value: 'Hello, I would like to book a course for three people.' } },
  } as unknown as Email);

  it.each([
    ['onReply', 'reply'],
    ['onReplyAll', 'replyAll'],
    ['onForward', 'forward'],
  ])('%s builds it from the message fetched in full, with its Reply-To and whole body', async (handler) => {
    const client = useAuthStore.getState().client as unknown as Record<string, unknown>;
    const getEmail = vi.fn(async (_id: string) => full());
    client.getEmail = getEmail;
    useEmailStore.setState({ emails: [message('m1', 30), row()] } as never);
    render(<MailApp />);
    await viewer();
    const m2 = useEmailStore.getState().emails[1];
    await act(async () => { await (seen.list![handler] as (e: Email) => Promise<void>)(m2); });
    await composer();
    await waitFor(() => expect(seen.composer?.sourceEmailId).toBe('m2'));
    expect(getEmail.mock.calls.map(([id]) => id)).toContain('m2');
    const quoted = seen.composer?.replyTo as Quoted;
    expect(quoted.replyToAddresses).toEqual([{ name: 'Visitor', email: 'visitor@example.net' }]);
    expect(quoted.body).toContain('three people');
  });

  it("doesn't fetch the message open in the reader again", async () => {
    const client = useAuthStore.getState().client as unknown as Record<string, unknown>;
    const getEmail = vi.fn(async (id: string) => message(id, 30));
    client.getEmail = getEmail;
    render(<MailApp />);
    const props = await viewer();
    await act(async () => { await (props.onReply as () => Promise<void>)(); });
    await composer();
    expect(getEmail.mock.calls.map(([id]) => id)).not.toContain('m1');
  });

  it("still opens the reply when the message can't be fetched", async () => {
    const client = useAuthStore.getState().client as unknown as Record<string, unknown>;
    client.getEmail = vi.fn(async () => null);
    useEmailStore.setState({ emails: [message('m1', 30), row()] } as never);
    render(<MailApp />);
    await viewer();
    const m2 = useEmailStore.getState().emails[1];
    await act(async () => { await (seen.list!.onReply as (e: Email) => Promise<void>)(m2); });
    const node = await composer();
    expect(node.dataset.mode).toBe('reply');
  });
});

describe('a Reply whose message is slow to arrive or never does', () => {
  const row = (id: string, minute: number): Email => {
    const { bodyValues: _body, ...rest } = message(id, minute) as Email;
    return rest as Email;
  };
  const start = async (getEmail: (id: string) => Promise<Email | null>) => {
    (useAuthStore.getState().client as unknown as Record<string, unknown>).getEmail = vi.fn(getEmail);
    useEmailStore.setState({ emails: [message('m1', 30), row('m2', 20), row('m3', 10)] } as never);
    render(<MailApp />);
    await viewer();
    return (id: string) => (seen.list!.onReply as (e: Email) => Promise<void>)(useEmailStore.getState().emails.find((e) => e.id === id)!);
  };

  it('opens the reply from the row when the fetch fails', async () => {
    const reply = await start(() => Promise.reject(new Error('offline')));
    await act(async () => { await reply('m2'); });
    await waitFor(() => expect(seen.composer?.sourceEmailId).toBe('m2'), { timeout: 4000 });
    expect((seen.composer?.replyTo as ReplyTo)?.subject).toBe('Subject m2');
  });

  it('answers its message when another one is opened while a plugin is asked', async () => {
    const asked = Promise.withResolvers<void>();
    const reply = await start((id) => Promise.resolve(message(id, 20)));
    emailHooks.onBeforeCompose.register('slow', (async () => { await asked.promise; }) as never);
    let first!: Promise<void>;
    await act(async () => { first = reply('m2'); await Promise.resolve(); });
    await waitFor(() => expect(useEmailStore.getState().selectedEmail?.id).toBe('m2'));
    act(() => { useEmailStore.getState().selectEmail(message('m1', 30)); });
    await act(async () => { asked.resolve(); await first; });
    await waitFor(() => expect(seen.composer?.sourceEmailId).toBe('m2'), { timeout: 4000 });
  });

  it('answers the message pressed last, whichever arrives first', async () => {
    const slow = Promise.withResolvers<Email>();
    const reply = await start((id) => (id === 'm2' ? slow.promise : Promise.resolve(message(id, 10))));
    let first!: Promise<void>;
    await act(async () => { first = reply('m2'); await reply('m3'); });
    await waitFor(() => expect(seen.composer?.sourceEmailId).toBe('m3'), { timeout: 5000 });
    await act(async () => { slow.resolve(message('m2', 20)); await first; });
    expect(seen.composer?.sourceEmailId).toBe('m3');
    expect(useEmailStore.getState().selectedEmail?.id).toBe('m3');
  });

  it('leaves a message begun meanwhile open', async () => {
    const slow = Promise.withResolvers<Email>();
    const reply = await start(() => slow.promise);
    let first!: Promise<void>;
    await act(async () => { first = reply('m2'); });
    fireEvent.click(screen.getByRole('button', { name: 'stub compose' }));
    const node = await composer();
    await act(async () => { slow.resolve(message('m2', 20)); await first; });
    expect(node.dataset.mode).toBe('compose');
    expect(useEmailStore.getState().selectedEmail?.id).toBe('m1');
  });
});

describe("a row's Reply where the row's message has a reply draft", () => {
  it.each([
    ['onReply'],
    ['onReplyAll'],
  ])('%s opens that draft, as Reply on the open message does', async (handler) => {
    // m2 answered by the saved draft d2, while m1 is open in the reader.
    const m2 = { ...message('m2', 20), messageId: '<m2@example.org>' } as Email;
    const d2 = {
      ...message('d2', 25), threadId: 't-m2', subject: 'Re: Subject m2', inReplyTo: ['<m2@example.org>'],
      keywords: { $draft: true, $seen: true }, mailboxIds: { drafts: true },
    } as unknown as Email;
    const client = useAuthStore.getState().client as unknown as Record<string, unknown>;
    client.getThread = vi.fn(async (threadId: string) => (threadId === 't-m2' ? { id: threadId, emailIds: ['m2', 'd2'] } : null));
    client.getSomeEmails = vi.fn(async () => [m2, d2]);
    client.getEmail = vi.fn(async (id: string) => (id === 'd2' ? d2 : message(id, 30)));
    useEmailStore.setState({ emails: [message('m1', 30), m2] } as never);
    render(<MailApp />);
    await viewer();
    await act(async () => { await (seen.list![handler] as (e: Email) => Promise<void>)(m2); });
    await composer();
    await waitFor(() => expect((seen.composer?.initialData as { draftId?: string } | null)?.draftId).toBe('d2'));
    expect(useEmailStore.getState().selectedEmail?.id).toBe('m2');
  });
});

describe('a plugin that enriches the message replied to', () => {
  it('hands the enriched message on to the next plugins, from the reader as from a conversation', async () => {
    emailHooks.onBeforeComposeOpenToReply.register('test', (email: Email) => ({ ...email, subject: 'Enriched subject' }));
    const before = vi.fn(() => undefined);
    emailHooks.onBeforeCompose.register('test', before);
    render(<MailApp />);
    const props = await viewer();
    await act(async () => { await (props.onReply as () => Promise<void>)(); });
    await composer();
    expect(before).toHaveBeenCalledWith(expect.objectContaining({ subject: expect.stringContaining('Enriched subject') }));
    expect(useEmailStore.getState().selectedEmail?.subject).toBe('Enriched subject');
  });
});

describe('a plugin that stops a reply', () => {
  it.each([
    ['onReply', 'onBeforeReply'],
    ['onReplyAll', 'onBeforeReplyAll'],
    ['onForward', 'onBeforeForward'],
  ] as const)("leaves the open message open after a row's %s", async (handler, hook) => {
    emailHooks[hook].register('test', () => false);
    render(<MailApp />);
    await viewer();
    const m2 = useEmailStore.getState().emails[1];
    await act(async () => { await (seen.list![handler] as (e: Email) => Promise<void>)(m2); });
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByTestId('composer')).not.toBeInTheDocument();
    expect(useEmailStore.getState().selectedEmail?.id).toBe('m1');
  });
});

describe("a plugin that stops a row's reply, with mail marked read at once", () => {
  it.each([
    ['onReply', 'onBeforeReply'],
    ['onReplyAll', 'onBeforeReplyAll'],
    ['onForward', 'onBeforeForward'],
  ] as const)("leaves the row's unread message unread after %s", async (handler, hook) => {
    emailHooks[hook].register('test', async () => {
      await new Promise((r) => setTimeout(r, 30));
      return false;
    });
    useSettingsStore.setState({ markAsReadDelay: 0 } as never);
    const m2 = { ...message('m2', 20), keywords: {} } as Email;
    const markAsRead = vi.fn().mockResolvedValue(true);
    useEmailStore.setState({ emails: [message('m1', 30), m2], markAsRead } as never);
    render(<MailApp />);
    await viewer();
    await act(async () => { await (seen.list![handler] as (e: Email) => Promise<void>)(m2); });
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(useEmailStore.getState().selectedEmail?.id).toBe('m1');
    expect(markAsRead.mock.calls.filter((call) => call[1] === 'm2')).toEqual([]);
  });
});

describe('a composer opened after a reply with text was sent', () => {
  beforeEach(() => {
    useEmailStore.setState({
      sendEmail: vi.fn().mockResolvedValue({ emailId: 'sent-1' }),
      refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined),
      markEmailKeyword: vi.fn().mockResolvedValue(undefined),
    } as never);
  });

  const sendReplyWithText = async () => {
    render(<MailApp />);
    const props = await viewer();
    await act(async () => { await (props.onReply as (text?: string) => Promise<void>)('Thanks!'); });
    await composer();
    expect(seen.composer?.initialDraftText).toBe('Thanks!');
    await act(async () => {
      await (seen.composer!.onSend as (data: Record<string, unknown>) => Promise<unknown>)({
        to: ['ann@example.org'], cc: [], bcc: [], subject: 'Re: Subject m1', body: 'Thanks!',
      });
    });
    await waitFor(() => expect(screen.queryByTestId('composer')).not.toBeInTheDocument());
  };

  it('starts a new message empty', async () => {
    await sendReplyWithText();
    fireEvent.click(screen.getByRole('button', { name: 'stub compose' }));
    await composer();
    expect(seen.composer?.mode).toBe('compose');
    expect(seen.composer?.initialDraftText).toBe('');
  });

  it('starts a forward empty', async () => {
    await sendReplyWithText();
    await act(async () => { await (seen.viewer!.onForward as () => Promise<void>)(); });
    await composer();
    expect(seen.composer?.mode).toBe('forward');
    expect(seen.composer?.initialDraftText).toBe('');
  });
});

describe('the phone conversation', () => {
  beforeEach(() => {
    device.current = { isMobile: true, isCompact: false };
    useEmailStore.setState({ selectedEmail: null } as never);
  });

  const openConversation = async () => {
    render(<MailApp />);
    await screen.findByText('message list', {}, { timeout: 5000 });
    const m1 = useEmailStore.getState().emails[0];
    const thread = { threadId: m1.threadId, threadKey: m1.threadId, emails: [m1], latestEmail: m1, emailCount: 1 } as unknown as ThreadGroup;
    await act(async () => { await (seen.list!.onOpenConversation as (t: ThreadGroup) => Promise<void>)(thread); });
    await screen.findByTestId('conversation', {}, { timeout: 5000 });
    expect(useUIStore.getState().activeView).toBe('viewer');
    return m1;
  };

  it.each([
    ['onReply', 'reply'],
    ['onReplyAll', 'replyAll'],
    ['onForward', 'forward'],
  ])('%s opens the composer as %s for that message', async (handler, mode) => {
    const m1 = await openConversation();
    await act(async () => { await (seen.conversation![handler] as (e: Email) => Promise<void>)(m1); });
    const node = await composer();
    expect(node.dataset.mode).toBe(mode);
    expect(useEmailStore.getState().selectedEmail?.id).toBe('m1');
    expect((seen.composer?.replyTo as ReplyTo)?.subject).toBe('Subject m1');
    expect(useUIStore.getState().activeView).toBe('viewer');
  });

  it.each([
    ['onReply', 'onBeforeReply', 'reply'],
    ['onReplyAll', 'onBeforeReplyAll', 'reply-all'],
    ['onForward', 'onBeforeForward', 'forward'],
  ] as const)('%s asks plugins first, as the reader does, and opens nothing when one says no', async (handler, hook, mode) => {
    const veto = vi.fn(() => false);
    emailHooks[hook].register('test', veto);
    const m1 = await openConversation();
    await act(async () => { await (seen.conversation![handler] as (e: Email) => Promise<void>)(m1); });
    expect(veto).toHaveBeenCalledWith(expect.objectContaining({ originalEmailId: 'm1', mode }));
    await act(() => new Promise((r) => setTimeout(r, 50)));
    expect(screen.queryByTestId('composer')).not.toBeInTheDocument();
    // As before the press: nothing open behind the conversation, which stays on screen.
    expect(useEmailStore.getState().selectedEmail).toBeNull();
    expect(screen.getByTestId('conversation')).toBeInTheDocument();
    expect(useUIStore.getState().activeView).toBe('viewer');
  });

  it('goes back to the list from the conversation', async () => {
    await openConversation();
    act(() => { (seen.conversation!.onBack as () => void)(); });
    await waitFor(() => expect(screen.queryByTestId('conversation')).not.toBeInTheDocument());
    expect(useUIStore.getState().activeView).toBe('list');
    expect(useEmailStore.getState().selectedEmail).toBeNull();
  });
});

describe('closing the composer', () => {
  it('goes back to the list on a phone, and stays on a computer', async () => {
    for (const isMobile of [false, true]) {
      device.current = { isMobile, isCompact: false };
      useUIStore.setState({ activeView: 'list' });
      const { unmount } = render(<MailApp />);
      fireEvent.click(screen.getByRole('button', { name: 'stub compose' }));
      await composer();
      expect(useUIStore.getState().activeView).toBe(isMobile ? 'viewer' : 'list');
      act(() => { (seen.composer!.onClose as () => void)(); });
      await waitFor(() => expect(screen.queryByTestId('composer')).not.toBeInTheDocument());
      expect(useUIStore.getState().activeView).toBe('list');
      unmount();
    }
  });
});

// #2525: a reply is written from the team mailbox its message is in, whatever folder is open.
describe('the shared mailbox a reply is written in', () => {
  const TEAM = 'team@example.org';
  const team = (login: string) => ({ id: `${login}:inbox`, name: 'Inbox', role: 'inbox', isShared: true, accountId: login, accountName: TEAM }) as Mailbox;
  const own = { ...inbox, accountId: 'acc', accountName: 'me@example.org' };
  const replyTo = async (stamps: Partial<Email>, state: object) => {
    const open = { ...message('m1', 30), ...stamps };
    useEmailStore.setState({ emails: [open], selectedEmail: open, ...state } as never);
    render(<MailApp />);
    const props = await viewer();
    await act(async () => { await (props.onReply as () => Promise<void>)(); });
    await composer();
    return seen.composer?.replyTo as ReplyTo;
  };

  it('is none for a message of the own inbox found from the open team folder', async () => {
    const found = await replyTo({ sourceClientAccountId: 'login', sourceAccountId: 'acc' }, {
      mailboxes: [own, team('team')], selectedMailbox: 'team:inbox', searchQuery: 'Subject', searchMailboxId: '',
    });
    expect(found?.sharedMailboxEmail).toBeUndefined();
  });

  it('is the team mailbox of another login in a merged view', async () => {
    const inTeam = await replyTo({ sourceClientAccountId: 'login-b', sourceAccountId: 'team', mailboxIds: { 'team:inbox': true } }, {
      mailboxes: [own], selectedMailbox: '', isUnifiedView: true, unifiedRole: 'inbox', accountMailboxes: { 'login-b|team': [team('team')] },
    });
    expect(inTeam?.sharedMailboxEmail).toBe(TEAM);
  });
});

describe('floating compose button with folderHeader on compact widths (#2535)', () => {
  it('shows the floating compose button when folderHeader is enabled but the sidebar is folded', () => {
    device.current = { isMobile: false, isCompact: true };
    useSettingsStore.setState({ folderHeader: true, proInterface: true } as never);
    render(<EmbeddedContext.Provider value={true}><MailApp /></EmbeddedContext.Provider>);
    expect(screen.getByRole('button', { name: 'sidebar.compose' })).toBeInTheDocument();
  });
});

// #2514: Reply all keeps the user's group, except in the group's own mailbox.
describe('the recipients a plugin is asked with for a reply to all', () => {
  const TEAM = 'team@example.org';
  const team = { id: 'team:inbox', name: 'Inbox', role: 'inbox', isShared: true, accountId: 'team', accountName: TEAM } as Mailbox;
  afterEach(() => {
    resetConfirmedGroups();
    useIdentityStore.setState({ identities: [] });
  });

  it.each([
    ["the user's own mailbox", 'inbox', ['ann@example.org', TEAM]],
    ["the group's mailbox", team.id, ['ann@example.org']],
  ])('are right for a message to the group in %s', async (_name, selectedMailbox, expected) => {
    const client = Object.assign(useAuthStore.getState().client!, { getAccountInfo: (id: string) => (id === 'team' ? { name: TEAM, isPersonal: false } : null) });
    useConfirmedGroups.getState().groups.set(client, new Set(['team']));
    useIdentityStore.setState({ identities: [{ id: 'me', email: 'me@example.org' }, { id: 'team', email: TEAM }] as never });
    const toGroup = { ...message('m1', 30), to: [{ email: TEAM }], cc: [], mailboxIds: { [selectedMailbox]: true } };
    useEmailStore.setState({ mailboxes: [inbox, team], selectedMailbox, emails: [toGroup], selectedEmail: toGroup } as never);
    const asked = vi.fn((_options: { to: string[]; cc: string[] }) => undefined);
    emailHooks.onBeforeCompose.register('test', asked as never);
    render(<MailApp />);
    const props = await viewer();
    await act(async () => { await (props.onReplyAll as () => Promise<void>)(); });
    await composer();
    const { to, cc } = asked.mock.calls[0][0];
    expect([...to, ...cc].map((address) => /[^\s<>]+@[^\s<>]+/.exec(address)?.[0])).toEqual(expected);
  });

  it.each([
    ['its own inbox', { sourceAccountId: 'acc-b', mailboxIds: { inbox: true } }, ['ann@example.org', TEAM]],
    ["the group's mailbox", { sourceAccountId: 'team', mailboxIds: { 'team:inbox': true } }, ['ann@example.org']],
  ])('are right in a merged view for a message to the group of another login in %s', async (_name, place, expected) => {
    const active = useAuthStore.getState().client!;
    const other = { ...active, getAccountId: () => 'acc-b', getAccountInfo: (id: string) => (id === 'team' ? { name: TEAM, isPersonal: false } : null) };
    useConfirmedGroups.getState().groups.set(other, new Set(['team']));
    useAuthStore.setState({
      getClientForAccount: (id: string) => (id === 'login-b' ? other : active) as never,
      getAllConnectedClients: () => new Map([['login', active], ['login-b', other]]) as never,
    });
    const toGroup = { ...message('m1', 30), to: [{ email: TEAM }], cc: [], sourceClientAccountId: 'login-b', ...place };
    useEmailStore.setState({
      selectedMailbox: '', isUnifiedView: true, unifiedRole: 'inbox', emails: [toGroup], selectedEmail: toGroup,
      accountMailboxes: { 'login-b|acc-b': [{ ...inbox, accountId: 'acc-b' }], 'login-b|team': [team] },
    } as never);
    const asked = vi.fn((_options: { to: string[]; cc: string[] }) => undefined);
    emailHooks.onBeforeCompose.register('test', asked as never);
    render(<MailApp />);
    const props = await viewer();
    await act(async () => { await (props.onReplyAll as () => Promise<void>)(); });
    await composer();
    const { to, cc } = asked.mock.calls[0][0];
    expect([...to, ...cc].map((address) => /[^\s<>]+@[^\s<>]+/.exec(address)?.[0])).toEqual(expected);
  });
});
