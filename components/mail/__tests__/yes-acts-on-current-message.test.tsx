import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { deleteMessages } from '@/lib/delete-messages';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { placesAsShown } from '@/lib/__tests__/helpers/places';
import { useSettingsStore } from '@/stores/settings-store';
import { useToastStore } from '@/stores/toast-store';
import { MailAskProvider } from '@/components/email/mail-ask';
import { MvListToolbar } from '@/components/email/mv-list-toolbar';
import { useSelectionBatchActions } from '@/components/email/use-selection-batch-actions';
import { emailKeyFor } from '@/lib/thread-utils';
import { undoHistory } from '@/lib/undo-history';
import { useEmailActions } from '../use-email-actions';
import { useMailShortcuts } from '../use-mail-shortcuts';
import { mailShortcutOptions } from './helpers/mail-shortcut-options';

// A question can stand for a while. The yes is about the message as it is by then.

vi.mock('@/i18n/catalog-ready', () => ({ isFullCatalogReady: () => true, waitForFullCatalog: async () => {} }));
type Keys = Record<string, () => Promise<void>>;
const keyboard = vi.hoisted(() => ({ handlers: null as Keys | null }));
vi.mock('@/hooks/use-keyboard-shortcuts', () => ({
  useKeyboardShortcuts: (options: { enabled?: boolean; handlers: Keys }) => { if (options.enabled) keyboard.handlers = options.handlers; },
}));

const folder = (id: string, role: string | undefined, over: Partial<Mailbox> = {}) => ({
  id, name: id, role, accountId: 'own', totalEmails: 1, unreadEmails: 0, totalThreads: 1, unreadThreads: 0, ...over,
}) as unknown as Mailbox;
const folders = [
  folder('inbox', 'inbox'), folder('trash', 'trash'), folder('archive', 'archive'), folder('work', undefined),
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

const actions = () => renderHook(() => useEmailActions({
  client: client as never, selectedEmail: null, emails: useEmailStore.getState().emails, viewMailboxes: folders,
  selectedMailbox: useEmailStore.getState().selectedMailbox, isUnifiedView: false, disableThreading: false, isMobile: false,
  cursorOnly: false, paneConversationView: false, fullscreenReading: false, mailLayout: 'split', interfaceLayout: 'classic' as never,
  conversationThread: null, closePhoneConversation: () => {}, ask: ask as never, moveUnavailableHint: () => undefined,
  backToList: () => {}, openEmail: async () => {}, showFolders: () => {},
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

/** Drawn first, then run: a hook draws nothing inside act. */
const archiveTicked = () => renderHook(() => useSelectionBatchActions({
  client: client as never, ask: ask as never, disableThreading: false, emails: [], isProcessing: false, later: (fn) => fn(),
  selectedEmailKeys: new Set(['a', 'b']), selectionFolders: { login: 'carol', mailboxes: folders }, selectionRows: 2, setIsProcessing: () => {},
})).result.current.handleBatchArchive;
const toolbarArchive = () => {
  render(<MailAskProvider value={ask as never}><MvListToolbar loadedCount={2} onRefresh={() => {}} /></MailAskProvider>);
  return async () => { fireEvent.click(screen.getByLabelText('archive')); };
};
const keyArchive = () => {
  renderHook(() => useMailShortcuts(mailShortcutOptions(message('a', ['inbox']), {
    client: client as never, ask: ask as never, selectedEmail: null, selectedEmailKeys: useEmailStore.getState().selectedEmailKeys,
  })));
  return () => keyboard.handlers!.onArchive();
};
const inInbox = (over: Partial<Email> = {}) => ['a', 'b'].map((id) => message(id, ['inbox'], { threadId: 't', ...over }));

it('a yes to a delete for good leaves a message alone that is in another folder now', async () => {
  client.getEmailPlace = vi.fn().mockResolvedValue({ inbox: 'inbox' });
  meanwhile = () => useEmailStore.setState({ emails: [message('a', ['inbox'])] });
  const now = actions();
  await act(async () => { await now.handleDelete(message('a', ['trash'])); });
  expect(client.deleteEmail).not.toHaveBeenCalled();
  expect(client.moveToTrash).not.toHaveBeenCalled();
  expect(useToastStore.getState().toasts.map((toast) => toast.title)).toEqual(['pwaWindows.message_moved']);
});

it.each([
  ['a delete', () => { const now = actions(); return () => now.handleDelete(inInbox()[0]); }],
  ['a delete of ticked messages', () => removeSelected],
  ['a delete in the open conversation', () => {
    const now = actions();
    return () => now.handleDeleteConversationMessage(inInbox()[0], { client: client as never, clientAccountId: 'carol', accountId: undefined }, { leave: () => {}, restore: () => {} });
  }],
  ['an archived message', () => { const now = actions(); return () => now.handleArchive(inInbox()[0]); }],
  ['an archived conversation', () => { const now = actions(); return () => now.handleArchiveRow(inInbox()[0], inInbox()); }],
  ['archived ticked messages', archiveTicked],
  ['archived ticked messages, by the toolbar', toolbarArchive],
  ['archived ticked messages, by key', keyArchive],
])('a yes does nothing and says so once the message has left the list: %s', async (_what, prepare) => {
  useEmailStore.setState({ selectedMailbox: 'inbox', emails: inInbox(), selectedEmailKeys: new Set(['a', 'b']) });
  meanwhile = () => useEmailStore.setState({ emails: [message('c', ['inbox'])] });
  const run = prepare();
  await act(async () => { await run(); });
  for (const write of ['deleteEmail', 'batchDeleteEmails', 'moveToTrash', 'moveEmail', 'batchMoveEmails', 'batchArchiveEmails']) expect(client[write]).not.toHaveBeenCalled();
  expect(errors()).toEqual(['deep_link.message_not_found']);
});

it.each([
  ['a delete of ticked messages', () => removeSelected],
  ['archived ticked messages', archiveTicked],
  ['an archived conversation', () => { const now = actions(); return () => now.handleArchiveRow(useEmailStore.getState().emails[0], useEmailStore.getState().emails); }],
])('a yes goes for the message that is left, and the tick of the other one goes: %s', async (what, prepare) => {
  // A list that mixes accounts says so when it is asked for a message it doesn't hold.
  const rows = inInbox({ sourceClientAccountId: 'carol', sourceAccountId: 'own' });
  const keys = rows.map(emailKeyFor);
  useEmailStore.setState({ isUnifiedView: true, unifiedRole: 'inbox', selectedMailbox: '__unified_inbox__', emails: rows, selectedEmailKeys: new Set(what.includes('ticked') ? keys : []) });
  meanwhile = () => useEmailStore.setState({ emails: [rows[0]] });
  const run = prepare();
  await act(async () => { await run(); });
  expect([...client.batchMoveEmails.mock.calls.flatMap(([ids]) => ids), ...client.batchArchiveEmails.mock.calls.flatMap(([emails]) => emails.map(({ id }: Email) => id))]).toEqual(['a']);
  expect(errors()).toEqual([]);
  expect(useEmailStore.getState().selectedEmailKeys.size).toBe(0);
});

it.each([['the toolbar', toolbarArchive], ['the key', keyArchive]])('Archive of a conversation of drafts asks nothing and says why: %s', async (_what, prepare) => {
  const confirm = vi.spyOn(ask, 'confirm');
  const batchArchive = vi.fn();
  useEmailStore.setState({ selectedMailbox: 'inbox', emails: inInbox({ keywords: { $draft: true } }), selectedEmailKeys: new Set(['a', 'b']), batchArchive });
  const run = prepare();
  await act(async () => { await run(); });
  expect([confirm, batchArchive].map((mock) => mock.mock.calls.length)).toEqual([0, 0]);
  expect(useToastStore.getState().toasts.map((toast) => toast.title)).toEqual(['notifications.row_only_drafts']);
});

it.each([
  ['a delete', () => removeSelected],
  ['Archive', archiveTicked],
  ['Archive in the toolbar', toolbarArchive],
  ['the key for Archive', keyArchive],
])('a yes covers the messages asked about, whatever is ticked by then: %s', async (_what, prepare) => {
  const undoMove = vi.fn().mockResolvedValue(undefined);
  useEmailStore.setState({ selectedMailbox: 'inbox', emails: [...inInbox(), message('c', ['inbox'])], selectedEmailKeys: new Set(['a', 'b']), undoMove });
  meanwhile = () => useEmailStore.getState().selectAllEmails();
  const run = prepare();
  await act(async () => { await run(); });
  expect([...client.batchMoveEmails.mock.calls.flatMap(([ids]) => ids), ...client.batchArchiveEmails.mock.calls.flatMap(([emails]) => emails.map(({ id }: Email) => id))]).toEqual(['a', 'b']);
  expect(useEmailStore.getState().emails.map((email) => email.id)).toEqual(['c']);
  expect([...useEmailStore.getState().selectedEmailKeys]).toEqual(['c']);
  undoHistory().at(-1)!.run();
  expect(undoMove.mock.calls[0][1].flatMap((batch: { points: { id: string }[] }) => batch.points.map((point) => point.id))).toEqual(['a', 'b']);
});

it('a yes to "Delete forever?" for some says and undoes what it did with the others', async () => {
  const undoMove = vi.fn().mockResolvedValue(undefined);
  client.getEmailPlaces = vi.fn(placesAsShown);
  useEmailStore.setState({ emails: [message('a', ['trash']), message('b', ['inbox'])], selectedEmailKeys: new Set(['a', 'b']), undoMove });
  // b reached the Trash while the question stood: it was not to be destroyed.
  meanwhile = () => useEmailStore.setState({ emails: [message('a', ['trash']), message('b', ['trash'])] });
  await act(async () => { await removeSelected(); });
  expect([client.batchDeleteEmails.mock.calls.map(([ids]) => ids), client.batchMoveEmails.mock.calls.map(([ids]) => ids)]).toEqual([[['a']], [['b']]]);
  expect(useToastStore.getState().toasts.at(-1)!.title).toBe('notifications.deleted_mixed');
  undoHistory().at(-1)!.run();
  expect(undoMove.mock.calls[0][1].flatMap((batch: { points: { id: string }[] }) => batch.points.map((point) => point.id))).toEqual(['b']);
});

describe('Undo after a yes', () => {
  const asked = () => message('a', ['inbox']);

  it.each([
    ['a delete', () => { const now = actions(); return () => now.handleDelete(asked()); }],
    ['a delete of ticked messages', () => removeSelected],
    ['an archived conversation', () => { const now = actions(); return () => now.handleArchiveRow(asked(), useEmailStore.getState().emails); }],
    ['archived ticked messages', archiveTicked],
  ])('puts back the folders and flags they had by then: %s', async (_what, prepare) => {
    const undoMove = vi.fn().mockResolvedValue(undefined);
    useEmailStore.setState({ selectedMailbox: 'inbox', emails: inInbox(), selectedEmailKeys: new Set(['a', 'b']), undoMove });
    // Marked unread and copied to another folder while the question stood.
    meanwhile = () => useEmailStore.setState({ emails: inInbox({ keywords: {}, mailboxIds: { inbox: true, work: true } }) });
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
