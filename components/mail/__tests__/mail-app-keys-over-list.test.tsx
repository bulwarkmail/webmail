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
import { useUIStore } from '@/stores/ui-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { forgetEmailPrefetches } from '@/lib/email-prefetch';
import { resetDesktopCommands, runDesktopCommand } from '@/lib/desktop/commands';
import { useMoveDialogStore } from '@/components/email/move-to-dialog';

// What the keys and the desktop menu act on, with rows ticked and another message open: the message
// where it is on screen in the list's place, else the ticked rows.

const device = vi.hoisted(() => ({ current: { isMobile: false, isCompact: false }, splitFits: true }));
const seen = vi.hoisted(() => ({
  viewer: null as Record<string, unknown> | null,
  list: null as Record<string, unknown> | null,
  moving: null as string[] | null,
}));

vi.mock('next/dynamic', () => ({ default: (load: () => Promise<React.ComponentType<Record<string, unknown>>>) => {
  const Component = lazy(async () => ({ default: await load() }));
  return function Dynamic(props: Record<string, unknown>) {
    return <Suspense fallback={null}><Component {...props} /></Suspense>;
  };
} }));
vi.mock('@/components/email/email-composer', () => ({ EmailComposer: () => null }));
vi.mock('@/components/email/thread-conversation-view', () => ({ ThreadConversationView: () => <div data-testid="thread" /> }));
vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: (props: Record<string, unknown>) => {
    seen.viewer = props;
    return <div data-testid="reader">{(props.email as Email | null)?.id ?? 'empty'}</div>;
  },
}));
vi.mock('@/components/email/email-list', () => ({
  EmailList: (props: Record<string, unknown>) => {
    seen.list = props;
    return <div>message list</div>;
  },
}));
vi.mock('@/components/layout/sidebar', () => ({ Sidebar: () => null }));
vi.mock('@/components/layout/mv-side-panel', () => ({ MvSidePanel: () => null }));
vi.mock('@/components/search/mv-search-form', () => ({ MvSearchForm: () => null }));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/calendar-event-notification-toaster', () => ({ CalendarEventNotificationToaster: () => null }));
vi.mock('@/components/layout/share-notification-toaster', () => ({ ShareNotificationToaster: () => null }));
vi.mock('@/components/layout/mobile-header', () => ({ MobileHeader: ({ title }: { title: string }) => <div data-testid="phone-title">{title}</div> }));
vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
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
  useDeviceDetection: () => ({ ...device.current, isTablet: false, isDesktop: !device.current.isMobile }),
  useMediaQuery: () => false,
  useIsDesktop: () => !device.current.isMobile,
  atLeast: (px: number) => `(min-width: ${px}px)`,
  PHONE_BELOW: 768,
}));
vi.mock('@/components/email/move-to-dialog', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  MoveToDialog: ({ emails }: { emails: Email[] }) => { seen.moving = emails.map((e) => e.id); return null; },
}));
vi.mock('@/hooks/use-split-panes-fit', () => ({ useSplitPanesFit: () => device.splitFits }));
vi.mock('@/lib/push-bindings', () => ({ reconcilePushBindings: () => {}, releasePushBindings: () => {} }));

const { MailApp } = await import('../mail-app');

const folder = (id: string, role: string) => ({ id, name: id, role, totalEmails: 3, unreadEmails: 1 }) as Mailbox;
const folders = [folder('inbox', 'inbox'), folder('archive', 'archive'), folder('trash', 'trash')];
const message = (id: string, minute: number, seen = true): Email => ({
  id, threadId: `t-${id}`, subject: id, size: 1,
  receivedAt: new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString(),
  from: [{ email: 'ann@example.org' }], keywords: seen ? { $seen: true } : {}, mailboxIds: { inbox: true },
} as unknown as Email);

let client: Record<string, unknown>;
let toggleStar: ReturnType<typeof vi.fn>;
let deleteEmail: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) });
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  forgetEmailPrefetches();
  device.current = { isMobile: false, isCompact: false };
  device.splitFits = true;
  seen.viewer = null;
  seen.list = null;
  client = {
    getAccountId: () => 'acc', getUsername: () => 'me@example.org',
    getSieveAccountId: () => null, hasDelayedSend: () => false, getSession: () => null,
    getEmail: vi.fn(async (id: string) => ({ ...message(id, 0), bodyValues: {} })),
    markAsRead: vi.fn().mockResolvedValue(undefined),
  };
  useAuthStore.setState({
    isAuthenticated: true, isLoading: false, client: client as never, activeAccountId: 'login', identities: [],
    getClientForAccount: () => client as never,
    getAllConnectedClients: () => new Map([['login', client]]) as never,
  });
  useSettingsStore.setState({
    enableUnifiedMailbox: false, interfaceLayout: 'default', mailLayout: 'split', disableThreading: true,
    singleKeyShortcuts: true, markAsReadDelay: -1, confirmBulkDelete: false, deleteAction: 'trash', clearSearchOnFolderChange: false, proInterface: false,
  } as never);
  useUIStore.setState({ activeView: 'list', sidebarOpen: false });
  toggleStar = vi.fn().mockResolvedValue(true);
  deleteEmail = vi.fn().mockResolvedValue(true);
  useEmailStore.setState({
    emails: [message('m1', 30), message('m2', 20, false), message('m3', 10, false)],
    listRows: null, selectedEmail: null, selectedMailbox: 'inbox', mailboxes: folders,
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null,
    isScheduledView: false, isLoadingEmail: false, isLoading: false, searchQuery: '',
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', selectedKeyword: null,
    selectedEmailKeys: new Set(),
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchEmails: vi.fn().mockResolvedValue(undefined),
    fetchQuota: vi.fn().mockResolvedValue(undefined), fetchTagCounts: vi.fn().mockResolvedValue(undefined),
    refreshScheduledMetadata: vi.fn().mockResolvedValue(undefined),
    fetchEmailContent: vi.fn().mockResolvedValue(undefined),
    toggleStar,
    deleteEmail,
  } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const ready = () => screen.findByText('message list', {}, { timeout: 5000 });
const open = async (id: string) => {
  const email = useEmailStore.getState().emails.find((e) => e.id === id)!;
  await act(async () => { await (seen.list!.onEmailSelect as (e: Email) => Promise<unknown>)(email); });
};
const press = async (key: string, init: Partial<KeyboardEventInit> = {}) =>
  act(async () => { fireEvent.keyDown(window, { key, ...init }); });
const openId = () => useEmailStore.getState().selectedEmail?.id ?? null;
const settled = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });

describe('keys with rows ticked and another message open', () => {
  /** What was asked of the store, and for which messages. */
  let asked: string[];
  const originals = useEmailStore.getState();
  beforeEach(() => {
    asked = [];
    seen.moving = null;
    client.supportsContacts = () => false;
    window.bulwarkDesktop = { version: 1, platform: 'win32', menu: { setState: () => {}, onCommand: () => () => {} } } as never;
    const single = (name: string) => vi.fn(async (_client: unknown, id: string) => { asked.push(`${name} ${id}`); return true; });
    const batch = (name: string) => vi.fn(async () => { asked.push(`${name} ${[...useEmailStore.getState().selectedEmailKeys].join()}`); return true; });
    useEmailStore.setState({
      deleteEmail: single('delete'), moveThreadToMailbox: single('archive'), markAsSpam: single('spam'), toggleStar: single('star'), markAsRead: single('read'),
      batchDelete: batch('delete'), batchArchive: batch('archive'), batchMarkAsSpam: batch('spam'), batchSetStarred: batch('star'), batchMarkAsRead: batch('read'),
    } as never);
  });
  afterEach(() => {
    resetDesktopCommands();
    window.bulwarkDesktop = undefined;
    act(() => useMoveDialogStore.setState({ request: null }));
    const { deleteEmail: d, moveThreadToMailbox, markAsSpam, toggleStar: star, markAsRead, batchDelete, batchArchive, batchMarkAsSpam, batchSetStarred, batchMarkAsRead } = originals;
    useEmailStore.setState({ deleteEmail: d, moveThreadToMailbox, markAsSpam, toggleStar: star, markAsRead, batchDelete, batchArchive, batchMarkAsSpam, batchSetStarred, batchMarkAsRead });
  });

  const layouts: Record<string, () => void> = {
    'the focused layout': () => useSettingsStore.setState({ mailLayout: 'focus' }),
    'the split layout with room for one pane': () => { device.splitFits = false; },
    'Mountain View': () => useSettingsStore.setState({ interfaceLayout: 'mountain-view' }),
    'a phone': () => { device.current = { isMobile: true, isCompact: false }; },
    'the split layout': () => {},
    'the layout with the pane below': () => useSettingsStore.setState({ mailLayout: 'horizontal' }),
  };
  const COVERED = ['the focused layout', 'the split layout with room for one pane', 'Mountain View', 'a phone'];
  const BESIDE = ['the split layout', 'the layout with the pane below'];
  const command = (id: string) => act(async () => { runDesktopCommand(id); });
  const ACTIONS: [name: string, run: () => Promise<unknown>][] = [
    ['delete', () => press('Delete')], ['archive', () => press('e')], ['spam', () => press('!')],
    ['star', () => command('message.star')], ['read', () => command('message.markRead')],
  ];
  const show = async (layout: string) => {
    layouts[layout]();
    render(<MailApp />);
    await ready();
    act(() => useEmailStore.setState({ selectedEmailKeys: new Set(['m1', 'm3']) }));
    await open('m2');
  };
  const cases = (names: string[]) => names.flatMap((layout) => ACTIONS.map(([action, run]) => [action, layout, run] as const));

  it.each(cases(COVERED))('%s goes to the open message in its place: %s', async (action, layout, run) => {
    await show(layout);
    await run();
    await waitFor(() => expect(asked).toEqual([`${action} m2`]));
    expect([...useEmailStore.getState().selectedEmailKeys]).toEqual(['m1', 'm3']);
  });

  it.each(cases(BESIDE))('%s goes to the ticked rows beside it: %s', async (action, layout, run) => {
    await show(layout);
    await run();
    await waitFor(() => expect(asked).toEqual([`${action} m1,m3`]));
  });

  it.each([...COVERED.map((layout) => [layout, ['m2']] as const), ...BESIDE.map((layout) => [layout, ['m1', 'm3']] as const)])('Move to… takes the messages on screen: %s', async (layout, ids) => {
    await show(layout);
    await command('message.move');
    await waitFor(() => expect(seen.moving ?? useMoveDialogStore.getState().request?.emails.map((e) => e.id)).toEqual(ids));
  });

  it.each(COVERED.flatMap((layout) => [[layout, 'Back'], [layout, 'Escape']]))('the ticked rows count again in the list: %s, %s', async (layout, way) => {
    await show(layout);
    await screen.findByTestId('reader');
    if (way === 'Back') await act(async () => { (seen.viewer!.onBack as () => void)(); });
    else await press('Escape');
    expect(openId()).toBeNull();
    await press('Delete');
    await waitFor(() => expect(asked).toEqual(['delete m1,m3']));
  });

  it('Delete in full screen goes to the open message, with a row of its conversation ticked behind it', async () => {
    const answer = { ...message('m4', 5), threadId: 't-m2' };
    useSettingsStore.setState({ disableThreading: false });
    useEmailStore.setState({ emails: [...useEmailStore.getState().emails, answer] });
    render(<MailApp />);
    await ready();
    act(() => useEmailStore.setState({ selectedEmailKeys: new Set(['m4']), listRows: [{ key: 'm2', members: ['m2', 'm4'] }] as never }));
    await open('m2');
    await act(async () => { (seen.viewer!.onToggleFullscreen as () => void)(); });
    await press('Delete');
    await waitFor(() => expect(asked).toEqual(['delete m2']));
  });

  describe.each(['the split layout', 'the layout with the pane below'])('rows ticked with Shift+J in full screen: %s', (layout) => {
    const fullScreen = () => act(async () => { (seen.viewer!.onToggleFullscreen as () => void)(); });
    const readerPane = () => screen.getByTestId('reader').closest('[data-pane="reader"]')!;
    beforeEach(async () => {
      layouts[layout]();
      useEmailStore.setState({ lastSelectedEmailKey: null, selectionFocus: null });
      render(<MailApp />);
      await ready();
      await open('m2');
      await fullScreen();
      await press('J', { shiftKey: true });
      expect([...useEmailStore.getState().selectedEmailKeys]).toEqual(['m2', 'm3']);
    });

    it('leave the message on screen, and Delete goes to it', async () => {
      expect(screen.getByTestId('reader')).toHaveTextContent('m2');
      expect(readerPane()).not.toHaveClass('desk:hidden');
      await press('Delete');
      await waitFor(() => expect(asked).toEqual(['delete m2']));
    });

    it('count again out of full screen, and take the reader', async () => {
      await fullScreen();
      expect(seen.viewer!.isFullscreen).toBe(false);
      expect(seen.viewer!.email).toBeNull();
      await press('Delete');
      await waitFor(() => expect(asked).toEqual(['delete m2,m3']));
    });
  });

  it('follows the window when it gets too narrow for both panes', async () => {
    layouts['the split layout']();
    const page = render(<MailApp />);
    await ready();
    act(() => useEmailStore.setState({ selectedEmailKeys: new Set(['m1', 'm3']) }));
    await open('m2');
    device.splitFits = false;
    page.rerender(<MailApp linkSegments={undefined} />);
    await press('Delete');
    await waitFor(() => expect(asked).toEqual(['delete m2']));
  });

  it('Delete takes no ticked row with a conversation open on a phone', async () => {
    layouts['a phone']();
    client.getThreadEmails = vi.fn().mockResolvedValue([]);
    render(<MailApp />);
    await ready();
    act(() => useEmailStore.setState({ selectedEmailKeys: new Set(['m1', 'm3']) }));
    const latestEmail = useEmailStore.getState().emails[1];
    await act(async () => { await (seen.list!.onOpenConversation as (row: object) => Promise<void>)({ threadId: 't-m2', threadKey: 't-m2', latestEmail, emails: [latestEmail] }); });
    await screen.findByTestId('thread');
    await press('Delete');
    await settled();
    expect(asked).toEqual([]);
    expect([...useEmailStore.getState().selectedEmailKeys]).toEqual(['m1', 'm3']);
  });

  it('the menu offers what fits the open message, not the ticked rows', async () => {
    const reported: Record<string, unknown>[] = [];
    window.bulwarkDesktop = { version: 1, platform: 'win32', menu: { setState: (state: Record<string, unknown>) => { reported.push(state); }, onCommand: () => () => {} } } as never;
    await show('the focused layout');
    const line = (id: string) => reported.at(-1)?.[id];
    // It is read already.
    await waitFor(() => expect([line('message.reply'), line('message.markRead'), line('message.star')]).toEqual([true, false, { enabled: true, checked: false }]));
  });
});
