import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { deleteMessages } from '@/lib/delete-messages';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useToastStore } from '@/stores/toast-store';
import { useSelectionBatchActions } from '@/components/email/use-selection-batch-actions';
import { undoHistory } from '@/lib/undo-history';
import { useEmailActions } from '../use-email-actions';

// A yes acts on the message it was asked about, in the folder it was asked in.

vi.mock('@/i18n/catalog-ready', () => ({ isFullCatalogReady: () => true, waitForFullCatalog: async () => {} }));

const folder = (id: string, role: string | undefined, over: Partial<Mailbox> = {}) => ({
  id, name: id, role, accountId: 'own', totalEmails: 1, unreadEmails: 0, totalThreads: 1, unreadThreads: 0, ...over,
}) as unknown as Mailbox;
const team = (id: string, role: string) => folder(`team:${id}`, role, { originalId: id, accountId: 'team', isShared: true });
const folders = [
  folder('inbox', 'inbox'), folder('trash', 'trash'), folder('archive', 'archive'), folder('work', undefined),
  team('inbox', 'inbox'), team('trash', 'trash'), team('archive', 'archive'),
];
const message = (id: string, mailboxIds: string[], over: Partial<Email> = {}) => ({
  id, threadId: `t-${id}`, subject: id, receivedAt: '2026-12-01T10:00:00Z', keywords: { $seen: true },
  mailboxIds: Object.fromEntries(mailboxIds.map((m) => [m, true])), ...over,
}) as unknown as Email;

const authAtStart = useAuthStore.getState();
const mailAtStart = useEmailStore.getState();
let client: Record<string, ReturnType<typeof vi.fn>>;
/** What happens between the question and the yes. */
let meanwhile = () => {};
const ask = { confirm: async () => { meanwhile(); return true; }, place: (_at: string, row: React.ReactNode) => row, askingAt: null };

/** Another folder is opened, and its messages are there. */
const open = (id: string, emails: Email[]) => {
  useEmailStore.getState().selectMailbox(id);
  useEmailStore.setState({ emails });
};
const actions = () => renderHook(() => useEmailActions({
  client: client as never, selectedEmail: null, emails: useEmailStore.getState().emails, viewMailboxes: folders,
  selectedMailbox: useEmailStore.getState().selectedMailbox, isUnifiedView: false, disableThreading: false, isMobile: false,
  cursorOnly: false, paneConversationView: false, fullscreenReading: false, mailLayout: 'split', interfaceLayout: 'classic' as never,
  conversationThread: null, closePhoneConversation: () => {}, ask: ask as never, moveUnavailableHint: () => undefined,
  backToList: () => {}, openEmail: async () => {},
})).result.current;
const removeSelected = () => deleteMessages(useEmailStore.getState, useEmailStore.setState, {
  client: client as never, confirm: ask.confirm, t: (key) => key, tRemove: (key) => key,
  undo: { undo: '', done: '', failed: '' }, disableThreading: false,
});
const errors = () => useToastStore.getState().toasts.filter((toast) => toast.type === 'error').map((toast) => toast.title);

beforeEach(() => {
  client = {
    getAccountId: vi.fn(() => 'own'), getMailboxes: vi.fn().mockResolvedValue(folders),
    getThread: vi.fn(async (id: string) => ({ id, emailIds: [id.slice(2)] })), getEmailFields: vi.fn().mockResolvedValue([]),
    deleteEmail: vi.fn().mockResolvedValue(undefined), batchDeleteEmails: vi.fn().mockResolvedValue(undefined),
    moveToTrash: vi.fn().mockResolvedValue(undefined), moveEmail: vi.fn().mockResolvedValue(undefined),
    batchMoveEmails: vi.fn().mockResolvedValue(undefined), batchArchiveEmails: vi.fn().mockResolvedValue(undefined),
    removeEmailsFromMailbox: vi.fn().mockResolvedValue(undefined),
  };
  meanwhile = () => {};
  useToastStore.setState({ toasts: [] });
  useAuthStore.setState({
    activeAccountId: 'carol', client: client as never, getClientForAccount: (id: string) => (id === 'carol' ? client : undefined) as never,
    getAllConnectedClients: () => new Map([['carol', client]]) as never,
  });
  useSettingsStore.setState({
    deleteAction: 'trash', permanentlyDeleteJunk: false, confirmDelete: true, confirmArchive: true, confirmBulkDelete: true,
    archiveMode: 'single', disableThreading: false,
  } as never);
  useEmailStore.setState({
    mailboxes: folders, accountMailboxes: {}, viewingAccountId: null, isUnifiedView: false, unifiedRole: null, crossView: null,
    selectedKeyword: null, searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '', isScheduledView: false,
    selectedMailbox: 'trash', emails: [message('a', ['trash'])], selectedEmail: null, selectedEmailKeys: new Set(), threadEmailsCache: new Map(),
    error: null, hasMoreEmails: false,
    fetchMailboxes: vi.fn().mockResolvedValue(undefined), refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined),
  } as never);
});
afterEach(() => {
  vi.restoreAllMocks();
  useAuthStore.setState(authAtStart, true);
  useEmailStore.setState(mailAtStart, true);
});

describe('a yes to a question about one message', () => {
  it('deletes the message it was asked about', async () => {
    meanwhile = () => open('team:trash', [message('a', ['trash'])]);
    const now = actions();
    await act(async () => { await now.handleDelete(message('a', ['trash'])); });
    expect(client.deleteEmail.mock.calls).toEqual([['a', undefined]]);
    // The list on screen stays as it is.
    expect(useEmailStore.getState().emails).toHaveLength(1);
  });

  it('takes it out of the Trash it was asked in', async () => {
    const both = message('a', ['trash', 'inbox']);
    useEmailStore.setState({ emails: [both] });
    meanwhile = () => open('inbox', [both]);
    const now = actions();
    await act(async () => { await now.handleDelete(both); });
    expect(client.removeEmailsFromMailbox.mock.calls).toEqual([[['a'], 'trash', undefined]]);
    expect(client.moveToTrash).not.toHaveBeenCalled();
    expect(useEmailStore.getState().emails).toHaveLength(1);
  });

  it('goes by the folders the message is in now', async () => {
    meanwhile = () => open('inbox', [message('a', ['inbox'])]);
    const now = actions();
    await act(async () => { await now.handleDelete(message('a', ['trash'])); });
    expect(client.deleteEmail).not.toHaveBeenCalled();
    expect(client.moveToTrash).toHaveBeenCalledWith('a', 'trash', undefined, false);
  });

  it('does nothing and says so when it is no longer in the list', async () => {
    meanwhile = () => useEmailStore.setState({ emails: [] });
    const now = actions();
    await act(async () => { await now.handleDelete(message('a', ['trash'])); });
    expect(client.deleteEmail).not.toHaveBeenCalled();
    expect(errors()).toEqual(['deep_link.message_not_found']);
  });

  it('archives the message it was asked about', async () => {
    useEmailStore.setState({ selectedMailbox: 'inbox', emails: [message('a', ['inbox'])] });
    meanwhile = () => open('team:inbox', [message('a', ['inbox'])]);
    const now = actions();
    await act(async () => { await now.handleArchive(message('a', ['inbox'])); });
    expect(client.moveEmail.mock.calls).toEqual([['a', 'archive', undefined]]);
  });

  it('keeps the folder it was asked in for a message read outside the list', async () => {
    const both = message('a', ['trash', 'inbox']);
    useEmailStore.setState({ emails: [both] });
    meanwhile = () => open('work', []);
    const now = actions();
    await act(async () => {
      await now.handleDeleteConversationMessage(both, { client: client as never, clientAccountId: 'carol', accountId: undefined }, { leave: () => {}, restore: () => {} });
    });
    expect(client.removeEmailsFromMailbox.mock.calls).toEqual([[['a'], 'trash', undefined]]);
    expect(client.moveToTrash).not.toHaveBeenCalled();
  });
});

describe('a yes to a question about several messages', () => {
  beforeEach(() => {
    useEmailStore.setState({ emails: [message('a', ['trash']), message('b', ['trash', 'inbox'])], selectedEmailKeys: new Set(['a', 'b']) });
  });

  it('does to each ticked message what it said', async () => {
    meanwhile = () => open('team:trash', [message('a', ['trash']), message('b', ['trash'])]);
    await removeSelected();
    expect(client.batchDeleteEmails.mock.calls).toEqual([[['a'], undefined]]);
    expect(client.removeEmailsFromMailbox.mock.calls).toEqual([[['b'], 'trash', undefined]]);
    expect(useEmailStore.getState().emails).toHaveLength(2);
  });

  it('keeps to the ticked messages until the last request', async () => {
    useEmailStore.setState({ selectedMailbox: 'work', emails: [message('a', ['trash']), message('b', ['work'])] });
    client.batchDeleteEmails.mockImplementation(async () => open('team:inbox', [message('b', ['inbox'])]));
    await removeSelected();
    expect(client.batchMoveEmails.mock.calls).toEqual([[['b'], 'trash', undefined, false]]);
    expect(useEmailStore.getState().emails).toHaveLength(1);
  });

  it('says so when the server refuses', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    useEmailStore.setState({ emails: [message('a', ['trash'])], selectedEmailKeys: new Set(['a']) });
    client.batchDeleteEmails.mockRejectedValue(new Error('refused'));
    meanwhile = () => open('team:trash', [message('a', ['trash'])]);
    await removeSelected();
    expect(errors()).toEqual(['notifications.error_deleting']);
  });

  it('does nothing and says so when none of them is in the list any more', async () => {
    meanwhile = () => useEmailStore.setState({ emails: [], selectedEmailKeys: new Set() });
    expect(await removeSelected()).toBe(false);
    expect(client.batchDeleteEmails).not.toHaveBeenCalled();
    expect(errors()).toEqual(['deep_link.message_not_found']);
  });

  it('keeps to the messages a spam report started with', async () => {
    useEmailStore.setState({ selectedMailbox: 'inbox', emails: [message('a', ['inbox']), message('b', ['inbox'])] });
    client.markAsSpam = vi.fn(async (id: string) => { if (id === 'a') open('team:inbox', [message('b', ['inbox'])]); });
    await useEmailStore.getState().batchMarkAsSpam(client as never, ['a', 'b']);
    expect(client.markAsSpam.mock.calls.map(([id, account]) => [id, account])).toEqual([['a', undefined], ['b', undefined]]);
    expect(useEmailStore.getState().emails).toHaveLength(1);
  });

  it('archives the conversation it was asked about', async () => {
    const members = ['a', 'b'].map((id) => message(id, ['inbox'], { threadId: 't' }));
    useEmailStore.setState({ selectedMailbox: 'inbox', emails: members, selectedEmailKeys: new Set() });
    meanwhile = () => open('team:inbox', [message('a', ['inbox'])]);
    const now = actions();
    await act(async () => { await now.handleArchiveRow(members[0], members); });
    const [emails, archive, , , account] = client.batchArchiveEmails.mock.calls[0];
    expect([emails.map((e: Email) => e.id), archive, account]).toEqual([['a', 'b'], 'archive', 'own']);
    expect(useEmailStore.getState().emails).toHaveLength(1);
  });
});

describe('Undo after a yes', () => {
  const asked = () => message('a', ['inbox']);
  /** Drawn first, then run: a hook draws nothing inside act. */
  const archiveTicked = () => renderHook(() => useSelectionBatchActions({
    client: client as never, ask: ask as never, disableThreading: false, emails: [], isProcessing: false, later: (fn) => fn(),
    selectedEmailKeys: new Set(['a', 'b']), selectionFolders: { login: 'carol', mailboxes: folders }, selectionRows: 2, setIsProcessing: () => {},
  })).result.current.handleBatchArchive;

  it.each([
    ['a delete', () => { const now = actions(); return () => now.handleDelete(asked()); }],
    ['a delete of ticked messages', () => removeSelected],
    ['an archived conversation', () => { const now = actions(); return () => now.handleArchiveRow(asked(), useEmailStore.getState().emails); }],
    ['archived ticked messages', archiveTicked],
  ])('puts back the folders and flags they had by then: %s', async (_what, prepare) => {
    const undoMove = vi.fn().mockResolvedValue(undefined);
    const rows = (over: Partial<Email>) => ['a', 'b'].map((id) => message(id, ['inbox'], { threadId: 't', ...over }));
    useEmailStore.setState({ selectedMailbox: 'inbox', emails: rows({}), selectedEmailKeys: new Set(['a', 'b']), undoMove });
    // Marked unread and copied to another folder while the question stood.
    meanwhile = () => useEmailStore.setState({ emails: rows({ keywords: {}, mailboxIds: { inbox: true, work: true } }) });
    const run = prepare();
    await act(async () => { await run(); });
    undoHistory().at(-1)!.run();
    const points = undoMove.mock.calls[0][1].flatMap((batch: { points: unknown[] }) => batch.points);
    expect(points.length).toBeGreaterThan(0);
    for (const point of points) expect(point).toMatchObject({ mailboxIds: { inbox: true, work: true }, seen: false });
  });

  it('leaves out one that had left the list', async () => {
    const undoMove = vi.fn().mockResolvedValue(undefined);
    useEmailStore.setState({ selectedMailbox: 'inbox', emails: [asked(), message('b', ['inbox'])], selectedEmailKeys: new Set(['a', 'b']), undoMove });
    meanwhile = () => useEmailStore.setState({ emails: [asked()] });
    const run = archiveTicked();
    await act(async () => { await run(); });
    undoHistory().at(-1)!.run();
    expect(undoMove.mock.calls[0][1].flatMap((batch: { points: { id: string }[] }) => batch.points.map((point) => point.id))).toEqual(['a']);
  });
});

describe('another folder on screen by the yes', () => {
  const count = (id: string) => useEmailStore.getState().mailboxes.find((m) => m.id === id)!.totalEmails;

  it.each([
    ['one message', () => { const now = actions(); return () => now.handleDelete(message('a', ['inbox'])); }],
    ['ticked messages', () => removeSelected],
  ])('goes on loading, and the counts of the folders it was about change: %s', async (_what, prepare) => {
    useEmailStore.setState({ selectedMailbox: 'inbox', emails: [message('a', ['inbox'])], selectedEmailKeys: new Set(['a']) });
    meanwhile = () => { open('work', []); useEmailStore.setState({ isLoading: true }); };
    const remove = prepare();
    await act(async () => { await remove(); });
    expect([count('inbox'), count('trash')]).toEqual([0, 2]);
    expect(useEmailStore.getState().isLoading).toBe(true);
  });

  it('keeps its ticks and its open message, and the login browsed keeps its counts', async () => {
    const dave = [folder('inbox', 'inbox', { totalEmails: 5 }), folder('trash', 'trash', { totalEmails: 5 })];
    useAuthStore.setState({ getClientForAccount: (() => client) as never });
    useEmailStore.setState({
      viewingAccountId: 'dave', accountMailboxes: { dave }, selectedMailbox: 'inbox', emails: [message('a', ['inbox'])], selectedEmailKeys: new Set(['a']),
    });
    client.batchMoveEmails.mockImplementation(async () => {
      useEmailStore.getState().selectAccountMailbox(null, 'inbox');
      const own = message('a', ['inbox']);
      useEmailStore.setState({ emails: [own], selectedEmail: own, selectedEmailKeys: new Set(['a']) });
    });
    await removeSelected();
    const state = useEmailStore.getState();
    expect([state.emails.length, state.selectedEmail?.id, [...state.selectedEmailKeys]]).toEqual([1, 'a', ['a']]);
    expect(state.accountMailboxes.dave.map((m) => m.totalEmails)).toEqual([4, 6]);
    expect([count('inbox'), count('trash')]).toEqual([1, 1]);
  });
});
