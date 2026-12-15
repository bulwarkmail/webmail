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
import { usePolicyStore } from '@/stores/policy-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllHooks } from '@/lib/plugin-hooks';

// The rule (components/mail/use-email-actions.ts): an action on a
// conversation row acts on the messages the row holds. Here a row of three
// messages, every action the list hands a row, and every key on a Mountain
// View cursor row, with the message ids the server is sent. Archive and
// Spam took the newest message alone, and the row counted down (5, 4, 3).
// The row's own buttons, swipe and menu hand the list's props the row's
// messages; that is tested in thread-row-conversation-actions.test.tsx.

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
vi.mock('@/components/email/email-viewer', () => ({ EmailViewer: () => null }));
vi.mock('@/components/email/email-composer', () => ({ EmailComposer: () => null }));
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

type Handler = (email: Email, ...rest: unknown[]) => unknown;
type RowProps = Record<string, Handler | Email[] | undefined> & { emails: Email[] };
// The conversation row: each action as the row hands it over, the newest message and the row's messages.
const ROW_ACTIONS: Record<string, (props: RowProps, newest: Email, members: Email[]) => unknown> = {
  delete: (p, n, m) => (p.onDelete as Handler)?.(n, m),
  move: (p, n, m) => (p.onMoveToMailbox as unknown as (id: string, to: string, key: undefined, c: Email[]) => unknown)?.(n.id, 'projects', undefined, m),
  archive: (p, n, m) => (p.onArchive as Handler)?.(n, m),
  spam: (p, n, m) => (p.onMarkAsSpam as Handler)?.(n, m),
  'not spam': (p, n, m) => (p.onUndoSpam as Handler)?.(n, m),
  'mark read': (p, n, m) => (p.onMarkAsRead as Handler)?.(n, true, m),
  star: (p, n, m) => (p.onToggleStar as Handler)?.(n, m),
  tag: (p, n, m) => (p.onSetTag as unknown as (id: string, tag: string, key: undefined, c: Email[]) => unknown)?.(n.id, 'red', undefined, m),
  pin: (p, n, m) => (p.onTogglePinned as Handler)?.(n, m),
};
vi.mock('@/components/email/email-list', () => ({
  EmailList: (props: RowProps & { selectedEmailKey?: string }) => {
    const members = props.emails.filter((e) => e.threadId === 't1');
    return (
      <div>
        <output aria-label="cursor">{props.selectedEmailKey ?? ''}</output>
        {Object.keys(ROW_ACTIONS).map((name) => (
          <button key={name} onClick={() => void ROW_ACTIONS[name](props, members[0], members)}>{`row ${name}`}</button>
        ))}
      </div>
    );
  },
}));

const { MailApp } = await import('../mail-app');

function mailbox(id: string, role: string | undefined): Mailbox {
  return {
    id, name: id, role, sortOrder: 0, totalEmails: 3, unreadEmails: 0, totalThreads: 1, unreadThreads: 0, isSubscribed: true,
    myRights: { mayAddItems: true, mayRemoveItems: true },
  } as Mailbox;
}
const folders = [
  mailbox('inbox', 'inbox'), mailbox('sent', 'sent'), mailbox('archive', 'archive'), mailbox('junk', 'junk'),
  mailbox('trash', 'trash'), mailbox('projects', undefined), mailbox('drafts', 'drafts'),
];
const message = (id: string, minute: number, extra: Partial<Email> = {}) => ({
  id, threadId: 't1', subject: 'Plans', receivedAt: new Date(Date.UTC(2026, 9, 31, 10, minute)).toISOString(),
  keywords: { $seen: false }, mailboxIds: { inbox: true }, from: [{ email: 'bob@example.org' }], ...extra,
}) as unknown as Email;
const other = { ...message('o1', 1), threadId: 't2' } as Email;

/** Every message id the server was sent, per method. */
let sent: Map<string, Set<string>>;
let client: Record<string, unknown>;
const IDS = new Set(['m1', 'm2', 'm3', 'o1', 'd1', 'd2']);
function record(method: string, args: unknown[]) {
  const ids = sent.get(method) ?? new Set<string>();
  const walk = (value: unknown) => {
    if (typeof value === 'string' && IDS.has(value)) ids.add(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value instanceof Set) value.forEach(walk);
    else if (value && typeof value === 'object' && 'id' in value) walk((value as { id: unknown }).id);
  };
  args.forEach(walk);
  sent.set(method, ids);
}
const touched = () => [...new Set([...sent.values()].flatMap((ids) => [...ids]))].sort();

function setup(emails: Email[], folder = 'inbox') {
  useEmailStore.setState({ emails, selectedMailbox: folder } as never);
  render(<MailApp />);
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  usePolicyStore.setState({ demoFeatureOverrides: { archiveActionEnabled: true } } as never);
  clearAllHooks();
  sent = new Map();
  const fixed: Record<string, unknown> = {
    getAccountId: () => 'acc', getUsername: () => 'a@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    keepsServerTextOrder: () => false,
    getMailboxes: async () => folders,
    getThread: async () => ({ id: 't1', emailIds: ['m1', 'm2', 'm3'] }),
    // A cursor row isn't opened: its message never needs to arrive.
    getEmail: () => new Promise(() => {}),
    getEmailFields: async () => [],
    getSomeEmails: async () => [],
    getEmails: async () => ({ emails: [], hasMore: false, total: 0 }),
  };
  // The calls that change mail: each records the ids it was sent.
  const WRITES = [
    'moveToTrash', 'batchMoveEmails', 'batchArchiveEmails', 'deleteEmail', 'batchDeleteEmails', 'moveEmail',
    'markAsSpam', 'undoSpam', 'markAsRead', 'batchMarkAsRead', 'toggleStar', 'batchUpdateKeywords', 'setKeyword',
    'removeEmailsFromMailbox', 'restoreEmails',
  ];
  client = { ...fixed };
  for (const method of WRITES) client[method] = (...args: unknown[]) => { record(method, args); return Promise.resolve(undefined); };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login-a', identities: [],
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({
    enableUnifiedMailbox: false, mailLayout: 'split', interfaceLayout: 'default', disableThreading: false,
    permanentlyDeleteJunk: false, deleteAction: 'trash', confirmDelete: false, confirmBulkDelete: true,
    confirmArchive: false, archiveMode: 'single', singleKeyShortcuts: true, markAsReadDelay: -1,
  } as never);
  useEmailStore.setState({
    selectedEmail: null, selectedKeyword: null, mailboxes: folders,
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    selectedEmailKeys: new Set(), unreadSection: null, listRows: null,
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
    refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined),
    fetchEmailContent: vi.fn().mockResolvedValue(undefined),
  } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ALL = ['m1', 'm2', 'm3'];
const inbox = () => [message('m3', 30), message('m2', 20), message('m1', 10), other];

// Action, the row's messages (the folder they are listed in), the ids sent.
const ROW_TABLE: Array<[string, () => Email[], string, string[]]> = [
  ['delete', inbox, 'inbox', ALL],
  ['move', inbox, 'inbox', ALL],
  ['archive', inbox, 'inbox', ALL],
  // A reply the user sent is no spam: their own copy stays out.
  ['spam', () => [message('m3', 30), message('m2', 20, { mailboxIds: { sent: true } }), message('m1', 10), other], 'inbox', ['m1', 'm3']],
  ['not spam', () => [message('m3', 30, { mailboxIds: { junk: true } }), message('m2', 20, { mailboxIds: { junk: true } }), message('m1', 10, { mailboxIds: { junk: true } }), other], 'junk', ALL],
  ['mark read', inbox, 'inbox', ALL],
  ['tag', inbox, 'inbox', ALL],
  // A starred or pinned row: the mark comes off every message of it that has it.
  ['star', () => [message('m3', 30, { keywords: { $flagged: true } }), message('m2', 20, { keywords: { $flagged: true } }), message('m1', 10, { keywords: { $flagged: true } }), other], 'inbox', ALL],
  ['pin', () => [message('m3', 30, { keywords: { $pinned: true } }), message('m2', 20, { keywords: { $pinned: true } }), message('m1', 10, { keywords: { $pinned: true } }), other], 'inbox', ALL],
];

describe('an action on a conversation row of three messages', () => {
  it.each(ROW_TABLE)('%s acts on the messages the row holds', async (action, emails, folder, expected) => {
    setup(emails(), folder);
    fireEvent.click(await screen.findByText(`row ${action}`, {}, { timeout: 5000 }));
    await waitFor(() => expect(touched()).toEqual(expected));
    // Nothing on the other conversation's row.
    expect(touched()).not.toContain('o1');
  });
});

// A search row holds what the search found, wherever it is: here an unsent
// reply in Drafts (the newest) and the user's reply in Sent beside two
// Inbox messages. No row action touches the draft; Archive and Spam leave
// the Sent copy in Sent.
const searchRow = () => [
  message('d1', 40, { mailboxIds: { drafts: true }, keywords: { $draft: true, $seen: false } }),
  message('m3', 30), message('m2', 20, { mailboxIds: { sent: true } }), message('m1', 10), other,
];
const SEARCH_TABLE: Array<[string, string[]]> = [
  ['delete', ALL],
  ['move', ALL],
  ['archive', ['m1', 'm3']],
  ['spam', ['m1', 'm3']],
  ['mark read', ALL],
  ['tag', ALL],
  // Nothing starred: the newest message that isn't the draft.
  ['star', ['m3']],
];

describe('an action on a search row with a draft and a Sent copy', () => {
  it.each(SEARCH_TABLE)('%s leaves the draft alone', async (action, expected) => {
    useEmailStore.setState({ searchQuery: 'plans' } as never);
    setup(searchRow(), 'inbox');
    fireEvent.click(await screen.findByText(`row ${action}`, {}, { timeout: 5000 }));
    await waitFor(() => expect(touched()).toEqual(expected));
    expect(touched()).not.toContain('d1');
  });

  it('says that Delete takes a message the user sent', async () => {
    useEmailStore.setState({ searchQuery: 'plans' } as never);
    setup(searchRow(), 'inbox');
    fireEvent.click(await screen.findByText('row delete', {}, { timeout: 5000 }));
    await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.message === 'includes_sent')).toBe(true));
  });

  // A row of only the user's own copies: Spam reported the newest of them,
  // teaching the filter their own mail. It reports nothing and says why.
  it('reports nothing for a row of only messages the user sent, and says so', async () => {
    useEmailStore.setState({ searchQuery: 'plans' } as never);
    setup([message('m3', 30, { mailboxIds: { sent: true } }), message('m2', 20, { mailboxIds: { sent: true } }), other], 'inbox');
    fireEvent.click(await screen.findByText('row spam', {}, { timeout: 5000 }));
    await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.title === 'notifications.spam_own_copies')).toBe(true));
    expect(touched()).toEqual([]);
  });

  // A search across folders lists rows from anywhere: the folder open
  // behind it says nothing about them. In Drafts, a row's Delete took the
  // draft; in Sent, Archive took the Sent copy.
  it.each([
    ['delete', 'drafts', ALL],
    ['archive', 'sent', ['m1', 'm3']],
  ])('%s with %s open behind a search across folders keeps to the rule', async (action, folder, expected) => {
    useEmailStore.setState({ searchQuery: 'plans', searchMailboxId: '' } as never);
    setup(searchRow(), folder);
    fireEvent.click(await screen.findByText(`row ${action}`, {}, { timeout: 5000 }));
    await waitFor(() => expect(touched()).toEqual(expected));
  });

  it.each(['delete', 'archive', 'move'])('%s on a search row of only drafts says why nothing happened', async (action) => {
    useEmailStore.setState({ searchQuery: 'plans' } as never);
    setup([
      message('d2', 40, { mailboxIds: { drafts: true }, keywords: { $draft: true } }),
      message('d1', 30, { mailboxIds: { drafts: true }, keywords: { $draft: true } }), other,
    ], 'inbox');
    fireEvent.click(await screen.findByText(`row ${action}`, {}, { timeout: 5000 }));
    await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.title === 'notifications.row_only_drafts')).toBe(true));
    expect(touched()).toEqual([]);
  });

  it('deletes the drafts of a row in Drafts', async () => {
    setup([
      message('d2', 40, { mailboxIds: { drafts: true }, keywords: { $draft: true } }),
      message('d1', 30, { mailboxIds: { drafts: true }, keywords: { $draft: true } }),
    ], 'drafts');
    // The row's conversation is t1; both are its drafts.
    fireEvent.click(await screen.findByText('row delete', {}, { timeout: 5000 }));
    await waitFor(() => expect(touched()).toEqual(['d1', 'd2']));
  });
});

// Mountain View: j puts the cursor on the conversation's row without opening it.
const KEY_TABLE: Array<[string, Partial<KeyboardEvent>, () => Email[], string, string[]]> = [
  ['#', { key: '#' }, inbox, 'inbox', ALL],
  ['e', { key: 'e' }, inbox, 'inbox', ALL],
  ['!', { key: '!' }, inbox, 'inbox', ALL],
  ['! in Junk', { key: '!' }, () => [message('m3', 30, { mailboxIds: { junk: true } }), message('m2', 20, { mailboxIds: { junk: true } }), message('m1', 10, { mailboxIds: { junk: true } }), other], 'junk', ALL],
  ['Shift+I', { key: 'I', shiftKey: true }, inbox, 'inbox', ALL],
  ['s on a starred row', { key: 's' }, () => [message('m3', 30, { keywords: { $flagged: true } }), message('m2', 20, { keywords: { $flagged: true } }), message('m1', 10, { keywords: { $flagged: true } }), other], 'inbox', ALL],
];

describe('a key on a Mountain View cursor row of three messages', () => {
  beforeEach(() => {
    useSettingsStore.setState({ interfaceLayout: 'mountain-view', mailLayout: 'focus' } as never);
  });

  it.each(KEY_TABLE)('%s acts on the messages the row holds', async (_name, key, emails, folder, expected) => {
    setup(emails(), folder);
    await screen.findByText('row delete', {}, { timeout: 5000 });
    await act(async () => { fireEvent.keyDown(window, { key: 'j' }); });
    expect(screen.getByLabelText('cursor').textContent).toBe('m3');
    sent.clear();
    await act(async () => { fireEvent.keyDown(window, key); });
    await waitFor(() => expect(touched()).toEqual(expected));
  });
});
