import React, { Suspense, lazy } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { emailKeyFor } from '@/lib/thread-utils';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';

// Every step to another message emptied the reading pane until its body was there.

type Shown = { email: Email | null; isLoading?: boolean; mvConversationPending?: boolean; onNavigateNext?: () => void; onDelete: () => unknown; onToggleStar: () => unknown; onQuickReply: (body: string) => Promise<boolean> };
const seen = vi.hoisted(() => ({ viewer: null as unknown, drawn: [] as (string | null)[], list: null as unknown }));
vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) { return <Suspense fallback={null}><Component {...props} /></Suspense>; };
} }));
vi.mock('@/components/email/email-viewer', () => ({ EmailViewer: (props: Shown) => {
  seen.viewer = props;
  seen.drawn.push(props.email?.bodyValues && !props.isLoading && !props.mvConversationPending ? props.email.id : null);
  return <div>reader</div>;
} }));
vi.mock('@/components/email/email-list', () => ({ EmailList: (props: unknown) => { seen.list = props; return <div>message list</div>; } }));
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
vi.mock('@/hooks/use-media-query', async (original) => ({
  ...await original<typeof import('@/hooks/use-media-query')>(),
  useDeviceDetection: () => ({ isMobile: false, isTablet: false, isDesktop: true }), useMediaQuery: () => false, useIsDesktop: () => true,
}));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));

const { useAuthStore } = await import('@/stores/auth-store');
const { useEmailStore } = await import('@/stores/email-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { usePluginStore } = await import('@/stores/plugin-store');
const { useThemeStore } = await import('@/stores/theme-store');
const { useToastStore } = await import('@/stores/toast-store');
const { forgetEmailPrefetches } = await import('@/lib/email-prefetch');
const { MailApp } = await import('../mail-app');

const row = (id: string): Email => ({
  id, threadId: `t-${id}`, subject: `Subject ${id}`, receivedAt: '2026-12-01T10:00:00Z', keywords: {}, mailboxIds: { in: true },
  from: [{ email: 'sam@example.org' }], to: [], preview: '', hasAttachment: false, size: 1,
}) as unknown as Email;
const full = (id: string) => ({ ...row(id), bodyValues: { 1: { value: 'Hi' } }, textBody: [{ partId: '1' }], htmlBody: [] }) as unknown as Email;
const inbox = { id: 'in', originalId: 'in', name: 'Inbox', role: 'inbox', accountId: 'own', isShared: false, sortOrder: 0, totalEmails: 3, unreadEmails: 3, totalThreads: 3, unreadThreads: 3, isSubscribed: true } as unknown as Mailbox;
const answers = new Map<string, { resolve: (email: Email | null) => void; reject: (error: Error) => void }>();
const answer = (id: string) => act(async () => { answers.get(id)!.resolve(full(id)); });
const markAsRead = vi.fn(async (..._args: unknown[]) => true);
const toggleStar = vi.fn(async (..._args: unknown[]) => true);
const sendEmail = vi.fn(async (..._args: unknown[]) => ({ emailId: 'sent' }));
const viewer = () => seen.viewer as Shown;
const list = () => seen.list as { selectedEmailKey?: string; onEmailSelect: (email: Email) => void };
const marked = () => list().selectedEmailKey;
const pick = (id: string) => act(async () => { list().onEmailSelect(row(id)); });

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no network')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  forgetEmailPrefetches();
  answers.clear();
  markAsRead.mockClear();
  toggleStar.mockClear();
  sendEmail.mockClear();
  const client = {
    getAccountId: () => 'own', getUsername: () => 'a@example.org', getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getMailboxes: vi.fn().mockResolvedValue([inbox]), getSharedAccounts: () => [], getThread: vi.fn(async () => null), getSomeEmails: vi.fn(async () => []),
    getEmail: vi.fn((id: string) => new Promise<Email | null>((resolve, reject) => { answers.set(id, { resolve, reject }); })),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never, getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({ enableUnifiedMailbox: false, mailLayout: 'split', markAsReadDelay: 0, showConversationInReader: false } as never);
  useEmailStore.setState({
    emails: ['a', 'b', 'c'].map(row), selectedEmail: null, opening: null, selectedMailbox: 'in', selectedKeyword: null, mailboxes: [inbox], listRows: null,
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null, isScheduledView: false, isLoadingEmail: false, isLoading: false,
    searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', selectedEmailKeys: new Set(), markAsRead, toggleStar, sendEmail,
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined), fetchQuota: vi.fn().mockResolvedValue(undefined),
    fetchTagCounts: vi.fn().mockResolvedValue(undefined), refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
  } as never);
  render(<MailApp />);
  await screen.findByText('message list', {}, { timeout: 15000 });
  await pick('a');
  await waitFor(() => expect(answers.has('a')).toBe(true));
  await answer('a');
  await waitFor(() => expect(viewer().email?.id).toBe('a'));
  seen.drawn.length = 0;
  markAsRead.mockClear();
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('another message in the reading pane', () => {
  it('leaves the last one there until it is in, marks its row at once and is read only then', async () => {
    await pick('b');
    expect(marked()).toContain('b');
    expect(viewer().email?.id).toBe('a');
    expect(markAsRead).not.toHaveBeenCalled();
    await act(async () => { await viewer().onToggleStar(); });
    expect(toggleStar.mock.calls[0][1]).toBe('a');
    await answer('b');
    await waitFor(() => expect(viewer().email?.id).toBe('b'));
    expect(seen.drawn).not.toContain(null);
    await waitFor(() => expect(markAsRead.mock.calls.map((call) => call[1])).toEqual(['b']));
  });

  it('is the last one asked for: Next goes on from the row marked, and a late answer is dropped', async () => {
    await act(async () => { viewer().onNavigateNext!(); });
    await act(async () => { viewer().onNavigateNext!(); });
    expect(marked()).toContain('c');
    await answer('c');
    await waitFor(() => expect(viewer().email?.id).toBe('c'));
    await answer('b');
    expect(viewer().email?.id).toBe('c');
  });

  it('is the next row with Thunderbird\'s keys: a folded conversation is one', async () => {
    const emails = ['a', 'b', 'b0', 'c'].map(row);
    const rows = [['a'], ['b', 'b0'], ['c']].map((ids) => ({ key: emailKeyFor(row(ids[0])), members: ids.map((id) => emailKeyFor(row(id))) }));
    await act(async () => {
      useSettingsStore.setState({ keySet: 'thunderbird' } as never);
      useEmailStore.setState({ emails, listRows: rows, listRowsEmails: emails } as never);
    });
    await act(async () => { viewer().onNavigateNext!(); });
    expect(marked()).toBe(emailKeyFor(row('b')));
    await act(async () => { viewer().onNavigateNext!(); });
    expect(marked()).toBe(emailKeyFor(row('c')));
    useSettingsStore.setState({ keySet: 'bulwark' } as never);
  });

  it('leaves the last one there, and says so, when it cannot be loaded', async () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    await pick('b');
    await act(async () => { answers.get('b')!.reject(new Error('502')); });
    await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(1));
    expect(viewer().email?.id).toBe('a');
    expect(marked()).toContain('a');
    quiet.mockRestore();
  });

  it('comes in one go after a delete too, and nothing acts on the one that left', async () => {
    const deleted = viewer();
    await act(async () => { useEmailStore.setState({ emails: ['b', 'c'].map(row), selectedEmail: row('b') } as never); });
    await waitFor(() => expect(answers.has('b')).toBe(true));
    expect(viewer().email?.id).toBe('a');
    await act(async () => { await deleted.onToggleStar(); });
    expect(toggleStar).not.toHaveBeenCalled();
    // Typed under the one that left: not sent as an answer to the next one, and the text stays.
    let sent: boolean | undefined;
    await act(async () => { sent = await deleted.onQuickReply('Thanks'); });
    expect(sent).toBe(false);
    expect(sendEmail).not.toHaveBeenCalled();
    expect(markAsRead).not.toHaveBeenCalled();
    await answer('b');
    await waitFor(() => expect(viewer().email?.id).toBe('b'));
    expect(seen.drawn).not.toContain(null);
  });
});
