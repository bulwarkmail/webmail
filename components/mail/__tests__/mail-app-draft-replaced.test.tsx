import { lazy, Suspense } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DraftServer, clientsOn } from '@/lib/__tests__/helpers/draft-server';
import { clearAllStores } from '@/lib/account-state-manager';
import { resetMailLinks } from '@/lib/desktop/mail-links';
import type { JMAPClient } from '@/lib/jmap/client';
import type { Email, Mailbox } from '@/lib/jmap/types';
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
 * real clients: the draft on screen is the one that opens, its old version goes,
 * and nothing else does.
 */

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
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
vi.mock('@/hooks/use-media-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-media-query')>()),
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }), useMediaQuery: () => false, useIsDesktop: () => true,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));

const { MailApp } = await import('../mail-app');

const wait = (ms = 80) => act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
const box = (id: string, account: string, shared = false) => ({
  id: shared ? `${account}:${id}` : id, originalId: id, name: id, role: id, accountId: account, isShared: shared, ...(shared ? { accountName: 'group@example.org' } : {}),
  sortOrder: 0, totalEmails: 1, unreadEmails: 0, totalThreads: 1, unreadThreads: 0, isSubscribed: true,
}) as Mailbox;
const foldersOf = (account: string, shared = false) => ['inbox', 'drafts', 'sent'].map((id) => box(id, account, shared));
/** The row a list has of a message: no body. */
const rowOf = ({ bodyValues: _b, textBody: _t, htmlBody: _h, ...row }: Record<string, unknown>) => row as unknown as Email;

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

const opened = () => screen.queryByTestId('composer-subject');
const said = () => useToastStore.getState().toasts.map((toast) => toast.title);
const theOther = (from: string, to: string) => ({ from, to, folder: to === 'group' ? 'group:drafts' : 'drafts' });

describe('a draft opened from the list', () => {
  const both = [...foldersOf('own'), ...foldersOf('group', true)];
  const ways = [theOther('own', 'group'), theOther('group', 'own')].flatMap((way) => [['a mail', false], ['another draft', true]].map(([what, draft]) => ({ ...way, what, draft: draft as boolean })));

  it.each(ways)('stays closed, and nothing changes, when it is not in the open folder ($from, $to, $what)', async ({ from, to, folder, draft }) => {
    const mine = servers.one.put(from, 'x1', 'my draft', { draft: true });
    servers.one.put(to, 'x1', 'the other', { draft });
    signIn('login-one', { mailboxes: both, selectedMailbox: folder, emails: [rowOf(mine)], selectedEmail: mine });
    await show();
    await act(async () => { void (seen.list?.onEmailSelect as (email: Email) => unknown)(useEmailStore.getState().emails[0]); });
    await wait(300);
    if (!opened()) await act(async () => { (seen.reader?.onEditDraft as (() => void) | undefined)?.(); });
    await wait(300);

    expect(opened()).toBeNull();
    expect(said()).not.toEqual([]);
    expect(servers.one.mail(from).get('x1')?.subject).toBe('my draft');
    expect(servers.one.mail(to).get('x1')?.subject).toBe('the other');
  }, 20_000);

  it.each(ways)('is edited and replaced where it is ($from, $to, $what)', async ({ from, to, draft }) => {
    const mine = servers.one.put(from, 'x1', 'my draft', { draft: true });
    servers.one.put(to, 'x1', 'the other', { draft });
    signIn('login-one', { mailboxes: both, selectedMailbox: from === 'group' ? 'group:drafts' : 'drafts', emails: [rowOf(mine)] });
    await show();
    await act(async () => { void (seen.list?.onEmailSelect as (email: Email) => unknown)(useEmailStore.getState().emails[0]); });

    expect(await edit('edited')).toBe('my draft');
    expect(servers.one.mail(from).get('x1')).toBeUndefined();
    expect([...servers.one.mail('own').values(), ...servers.one.mail('group').values()].map((m) => m.subject).sort()).toEqual(['edited', 'the other']);
  }, 20_000);

  it('is known by what was read, whatever a plugin makes of it before it opens', async () => {
    const mine = servers.one.put('own', 'x1', 'my draft', { draft: true });
    servers.one.put('own', 'x2', 'the other', { draft: true });
    emailHooks.onBeforeEditDraft.register('test', ((draft: Email) => ({ ...draft, id: 'x2', blobId: servers.one.mail('own').get('x2')!.blobId })) as never);
    signIn('login-one', { selectedMailbox: 'drafts', emails: [rowOf(mine)] });
    await show();
    await act(async () => { void (seen.list?.onEmailSelect as (email: Email) => unknown)(useEmailStore.getState().emails[0]); });

    await edit('edited');
    expect(servers.one.subjects('own', 'drafts').sort()).toEqual(['edited', 'the other']);
  }, 20_000);

  it('is saved through the login it was opened in', async () => {
    const mine = servers.one.put('own', 'x1', 'my draft', { draft: true });
    servers.two.put('own', 'x1', 'the other', { draft: true });
    signIn('login-one', { selectedMailbox: 'drafts', emails: [rowOf(mine)] });
    await show();
    await act(async () => { void (seen.list?.onEmailSelect as (email: Email) => unknown)(useEmailStore.getState().emails[0]); });
    await screen.findByTestId('composer-subject', {}, { timeout: 8000 });
    await act(async () => { useAuthStore.setState({ client: clients['login-two'] as never, activeAccountId: 'login-two' }); });
    if (opened()) await edit('edited').catch(() => {});
    expect([...servers.two.mail('own').values()].map((m) => m.subject)).toEqual(['the other']);
  }, 20_000);
});

describe('Discard', () => {
  it('removes the draft, and says so when it stays', async () => {
    const mine = servers.one.put('own', 'x1', 'my draft', { draft: true });
    signIn('login-one', { selectedMailbox: 'drafts', emails: [rowOf(mine)] });
    await show();
    await act(async () => { void (seen.list?.onEmailSelect as (email: Email) => unknown)(useEmailStore.getState().emails[0]); });
    await screen.findByTestId('composer-subject', {}, { timeout: 8000 });
    // Sent from somewhere else in the meantime: the copy in Sent is that message now.
    Object.assign(servers.one.mail('own').get('x1')!, { keywords: { $seen: true }, mailboxIds: { sent: true } });
    fireEvent.click(screen.getByTestId('composer-discard'));
    // Undo is over with the page.
    await act(async () => { window.dispatchEvent(new Event('pagehide')); });
    await waitFor(() => expect(said()).toContain('notifications.error_deleting'), { timeout: 8000 });
    expect(servers.one.subjects('own', 'sent')).toEqual(['my draft']);
  }, 20_000);
});
