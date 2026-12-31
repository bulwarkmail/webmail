import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DraftServer, clientsOn } from '@/lib/__tests__/helpers/draft-server';
import { clearAllStores } from '@/lib/account-state-manager';
import { openMailLink, resetMailLinks } from '@/lib/desktop/mail-links';
import type { JMAPClient } from '@/lib/jmap/client';
import { askerOf, markReadFrom } from '@/lib/jmap/core/origin';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { keepRescuedDraft } from '@/lib/popout/rescued-drafts';
import { saveQuickReplyDraft } from '@/lib/outgoing/quick-reply-envelope';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useIdentityStore } from '@/stores/identity-store';
import { usePluginStore } from '@/stores/plugin-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useThemeStore } from '@/stores/theme-store';
import { useToastStore } from '@/stores/toast-store';

/**
 * A draft opened from the page, edited in the real composer and saved, through
 * real clients: the draft on screen is the one that opens and is replaced.
 */

vi.mock('next/dynamic', async () => (await import('./helpers/mail-app-mocks')).lazyDynamic());
const seen = vi.hoisted(() => ({ list: null as Record<string, unknown> | null, reader: null as Record<string, unknown> | null }));
vi.mock('@/components/email/email-viewer', () => ({ EmailViewer: (props: Record<string, unknown>) => { seen.reader = props; return <div>reader</div>; } }));
vi.mock('@/components/email/email-list', () => ({ EmailList: (props: Record<string, unknown>) => { seen.list = props; return <div>message list</div>; } }));
vi.mock('@/components/layout/sidebar', () => ({ Sidebar: () => null }));
vi.mock('@/components/email/rich-text-editor', () => ({ RichTextEditor: () => <div>editor</div> }));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/layout/mobile-header', () => ({ MobileHeader: () => null }));
vi.mock('@/components/email/message-list-tabs', () => ({ useMessageListPanelProps: (id: string) => ({ id }), MessageListTabs: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => null }));
vi.mock('@/components/tour/tour-provider', () => ({ useTour: () => ({ activeTour: null, registerStep: vi.fn() }) }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-plugin-slot-offers', () => ({ usePluginSlotOffers: () => [] }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }), getCachedConfig: () => null }));
vi.mock('@/hooks/use-identity-sync', () => ({ useIdentitySync: () => {} }));
vi.mock('@/hooks/use-pro-multi-account-mailboxes', () => ({ useProMultiAccountMailboxes: () => {} }));
vi.mock('@/hooks/use-wopi-status', () => ({ useWopiStatus: () => null, canWopiOpen: () => false }));
vi.mock('@/hooks/use-browser-navigation', () => ({ useBrowserNavigation: () => {} }));
vi.mock('@/hooks/use-media-query', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/hooks/use-media-query')>()), ...(await import('./helpers/mail-app-mocks')).desktopScreen() }));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));

const { MailApp } = await import('../mail-app');

const wait = (ms = 80) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const box = (id: string, account: string, shared = false) => ({
  id: shared ? `${account}:${id}` : id, originalId: id, name: id, role: id, accountId: account, isShared: shared, ...(shared ? { accountName: 'group@example.org' } : {}),
  sortOrder: 0, totalEmails: 1, unreadEmails: 0, totalThreads: 1, unreadThreads: 0, isSubscribed: true,
}) as Mailbox;
const foldersOf = (account: string, shared = false) => ['inbox', 'drafts', 'sent'].map((id) => box(id, account, shared));
/** The row a list has of a message `login` read from `account`: no body. */
function rowOf({ bodyValues: _b, textBody: _t, htmlBody: _h, ...message }: Record<string, unknown>, login: string, account: string): Email {
  const row = message as unknown as Email;
  markReadFrom(askerOf(clients[login]), account, [row]);
  return row;
}

let servers: Record<'one' | 'two', DraftServer>;
let clients: Record<string, JMAPClient>;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  for (const level of ['error', 'warn'] as const) vi.spyOn(console, level).mockImplementation(() => {});
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  resetMailLinks();
  servers = { one: new DraftServer('one'), two: new DraftServer('two') };
  clients = clientsOn({ 'login-one': { server: servers.one, account: 'own' }, 'login-two': { server: servers.two, account: 'own' } });
});
afterEach(() => { clearAllStores(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function signIn(active: string, state: Record<string, unknown>) {
  const identities = [{ id: 'identity-1', email: 'me@example.org', name: 'Me' }] as never;
  useAccountStore.setState({ accounts: Object.keys(clients).map((id) => ({ id, email: 'me@example.org', username: 'me@example.org', isConnected: true })), activeAccountId: active } as never);
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: clients[active] as never, activeAccountId: active, identities,
    getClientForAccount: ((id: string) => clients[id]) as never, getAllConnectedClients: (() => new Map(Object.entries(clients))) as never,
  });
  useIdentityStore.setState({ identities } as never);
  useSettingsStore.setState({ proInterface: false, interfaceLayout: 'default', mailLayout: 'split', disableThreading: true } as never);
  useEmailStore.setState({
    ...useEmailStore.getInitialState(), mailboxes: foldersOf('own'), fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined), refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined), ...state,
  } as never, true);
}
const show = async () => { render(<MailApp />); await screen.findByText('message list', {}, { timeout: 8000 }); await wait(); };
/** Edits the subject and waits for the autosave. */
async function edit(subject: string) {
  const field = await screen.findByTestId('composer-subject', {}, { timeout: 8000 }) as HTMLInputElement;
  const opened = field.value;
  fireEvent.change(field, { target: { value: subject } });
  await waitFor(() => expect([...servers.one.calls, ...servers.two.calls].some((call) => call.startsWith('Email/set'))).toBe(true), { timeout: 8000 });
  await wait(300);
  return opened;
}

describe('a draft opened from a link', () => {
  it.each([
    ['one', 'two', 'a mail', false], ['two', 'one', 'a mail', false],
    ['one', 'two', 'another draft', true], ['two', 'one', 'another draft', true],
  ] as const)('is the one that is edited and replaced (%s, %s, %s)', async (mine, listed, _what, draft) => {
    servers[mine].put('own', 'x1', 'my draft', { draft: true });
    const other = servers[listed].put('own', 'x1', 'the other', { draft });
    signIn(`login-${mine}`, { viewingAccountId: `login-${listed}`, accountMailboxes: { [`login-${listed}`]: foldersOf('own') }, selectedMailbox: 'inbox', emails: [rowOf(other, `login-${listed}`, 'own')] });
    await show();
    await act(async () => { openMailLink({ kind: 'message', id: 'x1', accountId: `login-${mine}`, folderRef: 'drafts' } as never, undefined, () => {}); });
    await waitFor(() => expect(useEmailStore.getState().selectedEmail?.subject).toBe('my draft'));
    await act(async () => { (seen.reader?.onEditDraft as () => void)(); });

    expect(await edit('edited')).toBe('my draft');
    expect(servers[mine].subjects('own', 'drafts')).toEqual(['edited']);
    expect([...servers[listed].mail('own').values()].map((m) => m.subject)).toEqual(['the other']);
  }, 20_000);
});

describe('a draft clicked in the list', () => {
  it.each([
    ['own', 'group', 'a mail', false], ['group', 'own', 'a mail', false], ['own', 'group', 'another draft', true], ['group', 'own', 'another draft', true],
  ] as const)('is the only one that is replaced (%s, %s, %s)', async (from, to, _what, draft) => {
    const folders = [...foldersOf('own'), ...foldersOf('group', true)];
    const clicked = servers.one.put(from, 'x1', 'my draft', { draft: true });
    servers.one.put(to, 'x1', 'the other', { draft });
    signIn('login-one', { mailboxes: folders, selectedMailbox: to === 'group' ? 'group:drafts' : 'drafts', emails: [rowOf(clicked, 'login-one', from)] });
    await show();
    await act(async () => { void (seen.list?.onEmailSelect as (email: Email) => unknown)(useEmailStore.getState().emails[0]); });
    await wait(300);

    expect(await edit('edited')).toBe('my draft');
    // Saved where the From identity is, and gone where it was opened.
    expect(servers.one.subjects('own', 'drafts')).toContain('edited');
    expect(servers.one.subjects(from, 'drafts')).not.toContain('my draft');
    expect(servers.one.mail(to).get('x1')?.subject).toBe('the other');
  }, 20_000);
});

describe('a draft in the list', () => {
  const listed = (id: string) => {
    const draft = servers.one.put('own', id, 'as saved', { draft: true });
    signIn('login-one', { selectedMailbox: 'drafts', emails: [rowOf(draft, 'login-one', 'own')] });
    return draft;
  };
  const click = () => act(async () => { void (seen.list?.onEmailSelect as (email: Email) => unknown)(useEmailStore.getState().emails[0]); });

  it('goes on with its text that was not saved yet, as one draft', async () => {
    listed('x1');
    await show();
    // Kept before it was noted which version it had.
    act(() => keepRescuedDraft({
      to: '', cc: '', bcc: '', subject: 'typed since', body: 'text', showCc: false, showBcc: false, selectedIdentityId: null, subAddressTag: '', mode: 'compose',
      draftId: 'x1', draftAccountId: 'own', draftLocalAccountId: 'login-one', unsaved: true,
    }));
    await click();
    expect(await edit('edited')).toBe('typed since');
    expect(servers.one.subjects('own', 'drafts')).toEqual(['edited']);
  }, 20_000);

  it.each(['onBeforeEditDraft', 'onBeforeDraftAutoSave'] as const)('is the one replaced, whatever a plugin makes of its ids in %s', async (hook) => {
    listed('x1');
    const other = servers.one.put('own', 'x2', 'another draft', { draft: true });
    const plugin = vi.fn((draft: object) => ({ ...draft, id: 'x2', draftId: 'x2', blobId: other.blobId }));
    (emailHooks[hook] as unknown as { register: (id: string, handler: unknown) => void }).register('test', plugin);
    await show();
    await click();
    await edit('edited');
    expect(plugin).toHaveBeenCalled();
    expect(servers.one.subjects('own', 'drafts').sort()).toEqual(['another draft', 'edited']);
  }, 20_000);

  it('is not opened when what is read is not that draft', async () => {
    listed('x1');
    servers.one.put('own', 'x1', 'another draft', { draft: true });
    await show();
    await click();
    await waitFor(() => expect(useToastStore.getState().toasts.map((toast) => toast.title)).toContain('deep_link.message_not_found'));
    expect(screen.queryByTestId('composer-subject')).toBeNull();
  }, 20_000);

  it.each([['the draft', true], ['another draft', false]])('is read again when it is loaded but does not say where it is from, and %s is there', async (_what, same) => {
    const draft = listed('x1');
    // A copy without the mark of where it was read.
    useEmailStore.setState({ selectedEmail: JSON.parse(JSON.stringify(draft)) as Email });
    if (!same) servers.one.put('own', 'x1', 'another draft', { draft: true });
    await show();
    servers.one.calls.length = 0;
    await act(async () => { (seen.reader?.onEditDraft as () => void)(); });
    if (same) expect((await screen.findByTestId('composer-subject', {}, { timeout: 8000 }) as HTMLInputElement).value).toBe('as saved');
    else await waitFor(() => expect(useToastStore.getState().toasts.map((toast) => toast.title)).toContain('deep_link.message_not_found'));
    expect(servers.one.reads()[0]).toBe('Email/get own x1');
  }, 20_000);

  it('is not opened when it is no draft any more, though its text is there', async () => {
    const draft = listed('x1');
    const loaded = { ...draft, keywords: { $seen: true } } as unknown as Email;
    markReadFrom(askerOf(clients['login-one']), 'own', [loaded]);
    useEmailStore.setState({ selectedEmail: loaded });
    await show();
    await act(async () => { (seen.reader?.onEditDraft as () => void)(); });
    await waitFor(() => expect(useToastStore.getState().toasts.map((toast) => toast.title)).toContain('deep_link.message_not_found'));
    expect(screen.queryByTestId('composer-subject')).toBeNull();
  }, 20_000);

  it('reads the list again when its row is from before it reached the server', async () => {
    listed('local-1');
    servers.one.mail('own').clear();
    const refreshCurrentMailbox = vi.fn().mockResolvedValue(undefined);
    useEmailStore.setState({ refreshCurrentMailbox });
    await show();
    refreshCurrentMailbox.mockClear();
    await click();
    await waitFor(() => expect(useToastStore.getState().toasts.map((toast) => toast.title)).toContain('deep_link.message_not_found'));
    expect(refreshCurrentMailbox).toHaveBeenCalledOnce();
  }, 20_000);
});

describe('Edit as new', () => {
  const both = [...foldersOf('own'), ...foldersOf('group', true)];
  const editAsNew = (email: Email) => act(async () => { void (seen.list?.onEditAsNew as (email: Email) => unknown)(email); });

  it.each([
    ['a row', 'own', 'group'], ['a row', 'group', 'own'], ['a loaded message', 'own', 'group'], ['a loaded message', 'group', 'own'],
  ])('opens nothing when what is read is not the message clicked (%s, %s, %s)', async (what, from, to) => {
    const mine = servers.one.put(from, 'x1', 'my message');
    servers.one.put(to, 'x1', 'the other');
    const { bodyValues: _b, ...row } = mine;
    signIn('login-one', { mailboxes: both, selectedMailbox: to === 'group' ? 'group:inbox' : 'inbox', emails: [] });
    await show();
    await editAsNew((what === 'a row' ? row : mine) as unknown as Email);
    await waitFor(() => expect(useToastStore.getState().toasts.map((toast) => toast.title)).toEqual(['deep_link.message_not_found']));
    expect(screen.queryByTestId('composer-subject')).toBeNull();
  }, 20_000);

  it.each([['own', 'group'], ['group', 'own']])('takes the text of the message clicked, and leaves the message (%s, %s)', async (from, open) => {
    const mine = servers.one.put(from, 'x1', 'my message');
    servers.one.put(open, 'x1', 'the other');
    signIn('login-one', { mailboxes: both, selectedMailbox: open === 'group' ? 'group:inbox' : 'inbox', emails: [] });
    await show();
    await editAsNew(rowOf(mine, 'login-one', from));
    expect(await edit('edited')).toBe('my message');
    expect([servers.one.mail(from).get('x1')?.subject, servers.one.mail(open).get('x1')?.subject]).toEqual(['my message', 'the other']);
  }, 20_000);
});

describe('Open on a quick reply saved as a draft', () => {
  it.each([['alone', false], ['beside a message', true]])('opens it in a shared mailbox, and it goes on from there (%s)', async (_what, beside) => {
    const read = servers.one.put('own', 'm1', 'Plans', { messageId: ['m1@example.org'] }) as unknown as Email;
    signIn('login-one', { mailboxes: [...foldersOf('own'), ...foldersOf('group', true)], selectedMailbox: 'inbox', emails: [], selectedEmail: read });
    vi.spyOn(clients['login-one'], 'resolveSendAccountId').mockResolvedValue('group');
    const id = await saveQuickReplyDraft({ client: clients['login-one'], email: read, identities: useIdentityStore.getState().identities, body: 'On it.', replyPrefix: 'Re:' });
    if (beside) servers.one.put('own', id, 'a mail');
    servers.one.calls.length = 0;
    await show();
    const markEmailKeyword = vi.fn().mockResolvedValue(undefined);
    useEmailStore.setState({ markEmailKeyword });
    useSettingsStore.setState({ sendDelaySeconds: 0, sendConfirmation: false, attachmentReminderEnabled: false, placeholderWarningEnabled: false } as never);
    const answers = { emailId: 'm1', keyword: '$answered', login: 'login-one' };
    await act(async () => { (seen.reader?.onOpenQuickReplyDraft as (id: string, login: string, answers: unknown) => void)(id, 'login-one', answers); });

    expect(await edit('edited')).toBe('Re: Plans');
    expect(servers.one.subjects('group', 'drafts')).toEqual(['edited']);
    // Sent, it takes its last version along and marks the message it answers.
    fireEvent.click(screen.getAllByTestId('composer-send')[0]);
    await waitFor(() => expect(markEmailKeyword).toHaveBeenCalledExactlyOnceWith(clients['login-one'], 'm1', '$answered', { clientAccountId: 'login-one', accountId: undefined }), { timeout: 8000 });
    expect(servers.one.subjects('group', 'drafts')).toEqual([]);
    expect(servers.one.subjects('own', 'inbox')).toEqual(beside ? ['Plans', 'a mail'] : ['Plans']);
  }, 20_000);

  it('says that a copy is in Drafts when it is not clear which one is meant', async () => {
    const read = servers.one.put('own', 'm1', 'Plans', { messageId: ['m1@example.org'] }) as unknown as Email;
    signIn('login-one', { selectedMailbox: 'inbox', emails: [rowOf({ ...read }, 'login-one', 'own')], selectedEmail: read });
    servers.one.put('group', 'm2', 'Notes');
    const ids: string[] = [];
    for (const account of ['own', 'group']) {
      vi.spyOn(clients['login-one'], 'resolveSendAccountId').mockResolvedValue(account);
      ids.push(await saveQuickReplyDraft({ client: clients['login-one'], email: read, identities: useIdentityStore.getState().identities, body: 'On it.', replyPrefix: 'Re:' }));
    }
    expect(ids[1]).toBe(ids[0]);
    await show();
    const calls = servers.one.calls.length;
    await act(async () => { (seen.reader?.onOpenQuickReplyDraft as (id: string, login: string) => void)(ids[0], 'login-one'); });
    await wait();
    expect(useToastStore.getState().toasts.map((toast) => toast.title)).toEqual(['email_viewer.quick_reply_copy_in_drafts']);
    expect(servers.one.calls.slice(calls)).toEqual([]);
    expect(screen.queryByTestId('composer-subject')).toBeNull();
  }, 20_000);
});
