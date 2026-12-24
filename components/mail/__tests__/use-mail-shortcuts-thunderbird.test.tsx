import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';

// What Thunderbird's keys run in Mail beyond Bulwark's own handlers.

type Handlers = Record<string, ((arg?: unknown) => void) | undefined>;
const shortcuts = vi.hoisted(() => ({ handlers: null as Handlers | null }));
vi.mock('@/hooks/use-keyboard-shortcuts', () => ({
  // The page calls it twice; the mail keys are the call that is enabled.
  useKeyboardShortcuts: (options: { enabled?: boolean; handlers: Handlers }) => {
    if (options.enabled) shortcuts.handlers = options.handlers;
  },
}));

const { useMailShortcuts } = await import('../use-mail-shortcuts');

const mail = (id: string, threadId: string, seen = true) => ({ id, threadId, keywords: seen ? { $seen: true } : {} }) as unknown as Email;
const LIST = [mail('a1', 'a', false), mail('a2', 'a'), mail('b1', 'b', false), mail('b2', 'b', false), mail('c1', 'c', false)];

function setup(selectedEmail: Email, selected = new Set<string>()) {
  const later = Object.fromEntries(['handleEmailSelect', 'deleteSelectedRows', 'handleDelete', 'markReadWithUndo', 'markReadRow', 'setTagRow', 'handleForward'].map((name) => [name, vi.fn().mockResolvedValue(undefined)]));
  useEmailStore.setState({ selectedEmail });
  const all = new Proxy(later, {
    get: (target, key) => (key in target ? target[key as keyof typeof target] : vi.fn().mockResolvedValue(undefined)),
  });
  renderHook(() => useMailShortcuts({
    activeEmails: LIST, activeView: 'viewer' as never, archiveActionEnabled: true, client: {} as never,
    composerRequestCloseRef: { current: null }, confirmDialog: vi.fn() as never, cursorList: false, cursorOnly: false,
    deepLinkPane: null, disableThreading: false, interfaceLayout: 'default', isAuthenticated: true,
    isEmbedded: false, isMobile: false, isScheduledView: false, isUnifiedView: false, onDuty: true, rootRef: { current: null }, mailboxes: [], viewMailboxes: [],
    mvShell: false, openFailure: null, openMoveDialogFor: vi.fn(), paneConversationView: false,
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchQuery: '', selectedEmail,
    selectedEmailKeys: selected, selectedMailbox: 'inbox', selectedRowEmails: [selectedEmail],
    setActiveView: vi.fn(), setCursorOnly: vi.fn(), setMobileSearchOpen: vi.fn(), setOpenFailure: vi.fn(),
    setShowShortcutsModal: vi.fn(), setSidebarOpen: vi.fn(), showComposer: false, showCrossStarred: false,
    sidebarOpen: true, stepFrom: () => null, unifiedRole: null, viewingAccountId: null,
    later: all as never,
  }));
  return { handlers: shortcuts.handlers!, later };
}

describe('Thunderbird\'s keys in Mail', () => {
  const fetchThreadEmails = vi.fn(async () => []);
  beforeEach(() => {
    shortcuts.handlers = null;
    fetchThreadEmails.mockClear();
    useSettingsStore.setState({ keySet: 'thunderbird', emailKeywords: [{ id: 'red', label: 'Red', color: 'red' }, { id: 'blue', label: 'Blue', color: 'blue' }] });
    useEmailStore.setState({ emails: LIST, expandedThreadIds: new Set(), threadEmailCounts: new Map(), threadEmailsCache: new Map(), fetchThreadEmails } as never);
  });
  afterEach(() => {
    useSettingsStore.setState(useSettingsStore.getInitialState(), true);
    useEmailStore.setState(useEmailStore.getInitialState(), true);
  });

  it('are there only while the set is on', () => {
    useSettingsStore.setState({ keySet: 'bulwark' });
    expect(setup(LIST[0]).handlers.onExpandAll).toBeUndefined();
  });

  it('p goes up to the unread message above, t past the rest of the conversation', () => {
    const { handlers, later } = setup(LIST[2]);
    handlers.onPreviousUnread!();
    expect(later.handleEmailSelect).toHaveBeenLastCalledWith(LIST[0]);
    handlers.onNextUnreadConversation!();
    expect(later.handleEmailSelect).toHaveBeenLastCalledWith(LIST[4]);
  });

  it('* unfolds the conversations with several messages and marks none as read, \\ folds them', async () => {
    const autoMarkExpandedThreadAsRead = vi.fn();
    useEmailStore.setState({ autoMarkExpandedThreadAsRead } as never);
    const { handlers } = setup(LIST[0]);
    handlers.onExpandAll!();
    await vi.waitFor(() => expect(fetchThreadEmails).toHaveBeenCalledTimes(2));
    expect(useEmailStore.getState().expandedThreadIds.size).toBe(2);
    expect(autoMarkExpandedThreadAsRead).not.toHaveBeenCalled();
    handlers.onCollapseAll!();
    expect(useEmailStore.getState().expandedThreadIds.size).toBe(0);
  });

  it('r marks the whole conversation as read', () => {
    const { handlers, later } = setup(LIST[2]);
    handlers.onMarkConversationRead!();
    expect(later.markReadRow).toHaveBeenCalledWith([LIST[2], LIST[3]], true);
  });

  it('a digit sets the tag at that place, 0 takes all off, and a place without a tag does nothing', () => {
    const { handlers, later } = setup(LIST[1]);
    handlers.onTag!(2);
    expect(later.setTagRow).toHaveBeenLastCalledWith('a2', 'blue', expect.anything(), [LIST[1]]);
    handlers.onTag!(null);
    expect(later.setTagRow).toHaveBeenLastCalledWith('a2', null, expect.anything(), [LIST[1]]);
    handlers.onTag!(5);
    expect(later.setTagRow).toHaveBeenCalledTimes(2);
  });

  it('Shift+Delete is for good on the open message and on ticked ones, Delete is not', () => {
    const open = setup(LIST[0]);
    open.handlers.onDeleteForever!();
    expect(open.later.handleDelete).toHaveBeenLastCalledWith(true);
    open.handlers.onDelete!();
    expect(open.later.handleDelete).toHaveBeenLastCalledWith(false);
    const ticked = setup(LIST[0], new Set(['a1', 'b1']));
    ticked.handlers.onDeleteForever!();
    expect(ticked.later.deleteSelectedRows).toHaveBeenLastCalledWith(true);
  });
});
