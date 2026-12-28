import { act, cleanup, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { emailKeyFor, groupEmailsByThread } from '@/lib/thread-utils';
import { DragDropProvider } from '@/contexts/drag-drop-context';
import { ThreadListItem } from '@/components/email/thread-list-item';
import { useMailboxDrop } from '@/hooks/use-mailbox-drop';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useToastStore } from '@/stores/toast-store';
import { useUIStore } from '@/stores/ui-store';
import { useSelectionBatchActions } from '../use-selection-batch-actions';
import { deleteMessages } from '@/lib/delete-messages';

// A conversation row acts by the rule in lib/conversation-row.ts however it
// is acted on. Ticking the row and using the selection bar, and dragging
// the row (or the ticked rows) onto a folder, took every message the row
// showed: an unsent reply left Drafts, and Archive took the user's own
// reply out of Sent. Through the real store, hooks and row.

function mailbox(id: string, role: string | undefined): Mailbox {
  return {
    id, name: id, role, sortOrder: 0, totalEmails: 3, unreadEmails: 0, totalThreads: 1, unreadThreads: 0, isSubscribed: true,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true },
  } as Mailbox;
}
const folders = [
  mailbox('inbox', 'inbox'), mailbox('sent', 'sent'), mailbox('archive', 'archive'), mailbox('junk', 'junk'),
  mailbox('trash', 'trash'), mailbox('projects', undefined), mailbox('drafts', 'drafts'),
];
const message = (id: string, minute: number, extra: Partial<Email> = {}) => ({
  id, threadId: 't1', subject: 'Plans', receivedAt: new Date(Date.UTC(2026, 9, 31, 10, minute)).toISOString(),
  keywords: { $seen: false }, mailboxIds: { inbox: true }, from: [{ email: 'bob@example.org' }], size: 1, ...extra,
}) as unknown as Email;
const other = { ...message('o1', 1), threadId: 't2' } as Email;
// A search across folders: an unsent reply in Drafts (the newest), the
// user's reply in Sent and two Inbox messages, one row.
const searchRow = () => [
  message('d1', 40, { mailboxIds: { drafts: true }, keywords: { $draft: true, $seen: false } }),
  message('m3', 30), message('m2', 20, { mailboxIds: { sent: true } }), message('m1', 10), other,
];

let sent: Map<string, Set<string>>;
let client: Record<string, unknown>;
const IDS = new Set(['m1', 'm2', 'm3', 'o1', 'd1']);
function record(method: string, args: unknown[]) {
  const ids = sent.get(method) ?? new Set<string>();
  const walk = (value: unknown) => {
    if (typeof value === 'string' && IDS.has(value)) ids.add(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value instanceof Set) value.forEach(walk);
    else if (value && typeof value === 'object' && 'id' in value) walk((value as { id: unknown }).id);
    else if (value && typeof value === 'object') Object.keys(value).forEach(walk);
  };
  args.forEach(walk);
  sent.set(method, ids);
}
const touched = () => [...new Set([...sent.values()].flatMap((ids) => [...ids]))].sort();

function list(emails: Email[], ticked: Email[] = []) {
  useEmailStore.setState({ emails, selectedEmailKeys: new Set(ticked.map(emailKeyFor)) } as never);
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  useToastStore.setState({ toasts: [] });
  clearAllHooks();
  sent = new Map();
  client = {
    getAccountId: () => 'acc', getUsername: () => 'a@example.org',
    getMailboxes: async () => folders,
  };
  for (const method of [
    'moveToTrash', 'batchMoveEmails', 'batchArchiveEmails', 'deleteEmail', 'batchDeleteEmails', 'moveEmail', 'markAsSpam', 'undoSpam',
    'markAsRead', 'batchMarkAsRead', 'toggleStar', 'batchUpdateKeywords', 'setKeyword', 'removeEmailsFromMailbox', 'restoreEmails',
  ]) client[method] = (...args: unknown[]) => { record(method, args); return Promise.resolve(undefined); };
  useAuthStore.setState({
    isAuthenticated: true, client: client as never, activeAccountId: 'login-a',
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['login-a', client]]) as never,
  });
  useSettingsStore.setState({
    disableThreading: false, permanentlyDeleteJunk: false, deleteAction: 'trash', confirmDelete: false, confirmBulkDelete: false,
    confirmArchive: false, archiveMode: 'single', interfaceLayout: 'default', mailLayout: 'split',
  } as never);
  useUIStore.setState({ isMobile: false });
  useEmailStore.setState({
    selectedMailbox: 'inbox', selectedEmail: null, selectedKeyword: null, mailboxes: folders,
    viewingAccountId: null, accountMailboxes: {}, isUnifiedView: false, unifiedRole: null, isScheduledView: false,
    searchQuery: 'plans', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    threadEmailsCache: new Map(), error: null, isLoading: false,
    refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined), fetchMailboxes: vi.fn().mockResolvedValue(undefined),
    fetchTagCounts: vi.fn().mockResolvedValue(undefined),
  } as never);
});
afterEach(() => {
  cleanup();
  clearAllHooks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function bar() {
  const { result } = renderHook(() => useSelectionBatchActions({
    client: client as never, ask: { confirm: async () => true, place: (_at, row) => row, askingAt: null }, disableThreading: false,
    emails: useEmailStore.getState().emails, isProcessing: false, later: () => {},
    selectedEmailKeys: useEmailStore.getState().selectedEmailKeys,
    selectionFolders: { mailboxes: folders } as never, selectionRows: 1, setIsProcessing: () => {},
  }));
  return result.current;
}

// The selection bar's action, the ids it must send for the ticked search row.
const BAR_TABLE: Array<[string, (b: ReturnType<typeof bar>) => Promise<unknown>, string[]]> = [
  ['delete', (b) => b.handleBatchDelete(), ['m1', 'm2', 'm3']],
  ['move', (b) => b.handleBatchMoveToMailbox('projects'), ['m1', 'm2', 'm3']],
  ['archive', (b) => b.handleBatchArchive(), ['m1', 'm3']],
  ['spam', (b) => b.handleBatchMarkAsSpam(), ['m1', 'm3']],
  ['mark read', (b) => b.handleBatchMarkAsRead(true), ['m1', 'm2', 'm3']],
  ['star', (b) => b.handleBatchSetStarred(true), ['m1', 'm2', 'm3']],
  ['tag', (b) => b.handleBatchToggleTag('red'), ['m1', 'm2', 'm3']],
];

describe('the selection bar on a ticked conversation row of search results', () => {
  it.each(BAR_TABLE)('%s takes what the row\'s own action takes', async (_name, run, expected) => {
    const emails = searchRow();
    list(emails, emails.filter((e) => e.threadId === 't1'));
    const b = bar();
    await act(async () => { await run(b); });
    await waitFor(() => expect(touched()).toEqual(expected));
    expect(touched()).not.toContain('d1');
  });

  it('not spam takes every message of a row in Junk', async () => {
    const inJunk = [message('m3', 30, { mailboxIds: { junk: true } }), message('m2', 20, { mailboxIds: { junk: true } }), other];
    useEmailStore.setState({ selectedMailbox: 'junk', searchQuery: '' } as never);
    list(inJunk, inJunk.slice(0, 2));
    const b = bar();
    await act(async () => { await b.handleBatchUndoSpam(); });
    await waitFor(() => expect(touched()).toEqual(['m2', 'm3']));
  });

  it('takes a draft ticked on its own', async () => {
    const emails = searchRow();
    list(emails, [emails[0]]);
    const b = bar();
    await act(async () => { await b.handleBatchDelete(); });
    await waitFor(() => expect(touched()).toEqual(['d1']));
  });

  it('says why when a ticked row of only drafts is left alone', async () => {
    const drafts = [
      message('d1', 40, { mailboxIds: { drafts: true }, keywords: { $draft: true } }),
      message('m3', 30, { mailboxIds: { drafts: true }, keywords: { $draft: true } }), other,
    ];
    list(drafts, drafts.slice(0, 2));
    const b = bar();
    await act(async () => { await b.handleBatchArchive(); });
    await waitFor(() => expect(useToastStore.getState().toasts.some((t) => t.title === 'row_only_drafts')).toBe(true));
    expect(touched()).toEqual([]);
  });
});

// The Mountain View toolbar and the keyboard shortcuts call the store's batch
// actions on the ticks: the store keeps to the rule itself.
const STORE_TABLE: Array<[string, () => Promise<unknown>, string[]]> = [
  ['delete', () => deleteMessages(useEmailStore.getState, useEmailStore.setState, { client: client as never, confirm: async () => true, t: ((k: string) => k) as never, tRemove: ((k: string) => k) as never, undo: {} as never, disableThreading: false }), ['m1', 'm2', 'm3']],
  ['archive', () => useEmailStore.getState().batchArchive(client as never), ['m1', 'm3']],
  ['move', () => useEmailStore.getState().batchMoveToMailbox(client as never, 'projects'), ['m1', 'm2', 'm3']],
  ['mark read', () => useEmailStore.getState().batchMarkAsRead(client as never, true), ['m1', 'm2', 'm3']],
  ['star', () => useEmailStore.getState().batchSetStarred(client as never, true), ['m1', 'm2', 'm3']],
  ['tag', () => useEmailStore.getState().batchSetTag(client as never, 'red', true), ['m1', 'm2', 'm3']],
];

describe("the store's batch actions on a ticked conversation row of search results", () => {
  it.each(STORE_TABLE)('%s takes what the own action of the row takes', async (_name, run, expected) => {
    const emails = searchRow();
    list(emails, emails.filter((e) => e.threadId === 't1'));
    await act(async () => { await run(); });
    await waitFor(() => expect(touched()).toEqual(expected));
  });
});

function Folder({ target }: { target: Mailbox }) {
  const { dropHandlers } = useMailboxDrop({ mailbox: target, onSuccess: () => {}, onError: () => {} });
  return <div data-testid={`folder-${target.id}`} {...dropHandlers} />;
}

function renderRowAndFolders(emails: Email[]) {
  const thread = groupEmailsByThread(emails).find((g) => g.emails.some((e) => e.threadId === 't1'))!;
  const ui = render(
    <DragDropProvider>
      <ThreadListItem thread={thread} isExpanded={false} onToggleExpand={() => {}} onEmailSelect={() => {}} />
      {folders.map((f) => <Folder key={f.id} target={f} />)}
    </DragDropProvider>,
  );
  const row = ui.getAllByText('Plans')[0].closest('[draggable]') as HTMLElement;
  return { ...ui, row };
}

async function dragOnto(ui: ReturnType<typeof renderRowAndFolders>, folderId: string) {
  const payload = new Map<string, string>();
  const dataTransfer = {
    effectAllowed: '', dropEffect: '', setDragImage: vi.fn(),
    setData: (type: string, value: string) => payload.set(type, value),
    getData: (type: string) => payload.get(type) ?? '',
  };
  fireEvent.dragStart(ui.row, { dataTransfer });
  await act(async () => { fireEvent.drop(ui.getByTestId(`folder-${folderId}`), { dataTransfer }); });
}

// The drop, the ids moved.
const DRAG_TABLE: Array<[string, string, string[]]> = [
  ['a folder', 'projects', ['m1', 'm2', 'm3']],
  ['Archive', 'archive', ['m1', 'm3']],
  ['Junk', 'junk', ['m1', 'm3']],
  ['Trash', 'trash', ['m1', 'm2', 'm3']],
];

describe('dragging a conversation row of search results', () => {
  it.each(DRAG_TABLE)('onto %s takes what the row\'s own action takes', async (_name, folderId, expected) => {
    const emails = searchRow();
    list(emails);
    const ui = renderRowAndFolders(emails);
    await dragOnto(ui, folderId);
    await waitFor(() => expect(touched()).toEqual(expected));
  });

  it.each(DRAG_TABLE)('ticked, onto %s takes what the bar takes', async (_name, folderId, expected) => {
    const emails = searchRow();
    list(emails, emails.filter((e) => e.threadId === 't1'));
    const ui = renderRowAndFolders(emails);
    await dragOnto(ui, folderId);
    await waitFor(() => expect(touched()).toEqual(expected));
  });
});
