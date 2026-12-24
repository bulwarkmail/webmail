import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { usePolicyStore } from '@/stores/policy-store';

// The desktop app's View > Reading pane switches the mail layout. An admin who
// locks or hides the layout keeps it as set there too, as the list menus do
// with sorting and grouping by date. The policy mostly arrives after the mail
// view is on screen, so the menu has to follow it while mounted.

type Item = { enabled?: boolean; checked?: boolean };
const menu = vi.hoisted(() => ({ state: null as Record<string, unknown> | null }));
vi.mock('@/lib/desktop/commands', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/desktop/commands')>()),
  useDesktopCommands: (_handlers: unknown, state: Record<string, unknown>) => { menu.state = state; },
}));
vi.mock('@/hooks/use-keyboard-shortcuts', () => ({ useKeyboardShortcuts: () => {} }));

const { useMailShortcuts } = await import('../use-mail-shortcuts');

const message = { id: 'm1', keywords: { $seen: true } } as unknown as Email;

function mountMailView() {
  return renderHook(() => useMailShortcuts({
    activeEmails: [message], activeView: 'viewer' as never, archiveActionEnabled: true, client: null,
    composerRequestCloseRef: { current: null }, confirmDialog: vi.fn() as never, cursorList: false, cursorOnly: false,
    deepLinkPane: null, disableThreading: false, interfaceLayout: 'default', isAuthenticated: true,
    isEmbedded: false, isMobile: false, isScheduledView: false, isUnifiedView: false, onDuty: true, rootRef: { current: null }, mailboxes: [], viewMailboxes: [],
    mvShell: false, openFailure: null, openMoveDialogFor: vi.fn(), paneConversationView: false,
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchQuery: '', selectedEmail: message,
    selectedEmailKeys: new Set(), selectedMailbox: 'inbox', selectedRowEmails: [message],
    setActiveView: vi.fn(), setCursorOnly: vi.fn(), setMobileSearchOpen: vi.fn(), setOpenFailure: vi.fn(),
    setShowShortcutsModal: vi.fn(), setSidebarOpen: vi.fn(), showComposer: false, showCrossStarred: false,
    sidebarOpen: true, stepFrom: () => null, unifiedRole: null, viewingAccountId: null,
    later: new Proxy({}, { get: () => vi.fn().mockResolvedValue(undefined) }) as never,
  }));
}

const readingPane = () => ['split', 'horizontal', 'focus'].map((layout) => menu.state?.[`view.layout.${layout}`] as Item);
const enabled = () => readingPane().map((item) => item.enabled);

const restrict = (mailLayout: { locked?: boolean; hidden?: boolean }) => act(() => {
  usePolicyStore.setState((state) => ({
    policy: { ...state.policy, restrictions: { ...state.policy.restrictions, mailLayout } },
  }));
});

describe('View > Reading pane in the desktop app', () => {
  const policy = usePolicyStore.getState();
  afterEach(() => {
    usePolicyStore.setState(policy, true);
    menu.state = null;
  });

  it('switches the layout while the admin leaves it to the user', () => {
    mountMailView();
    expect(enabled()).toEqual([true, true, true]);
  });

  it('keeps a layout the admin locks or hides, and lets go once the admin does', () => {
    mountMailView();
    expect(enabled()).toEqual([true, true, true]);

    restrict({ locked: true });
    expect(enabled()).toEqual([false, false, false]);
    // The layout in force stays ticked.
    expect(readingPane().filter((item) => item.checked)).toHaveLength(1);

    restrict({ hidden: true });
    expect(enabled()).toEqual([false, false, false]);

    restrict({});
    expect(enabled()).toEqual([true, true, true]);
  });
});
