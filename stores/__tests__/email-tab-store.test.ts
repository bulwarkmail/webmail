import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeClientDouble, type ClientDouble } from '@/lib/__tests__/helpers/client-double';
import { clearAllStores } from '@/lib/account-state-manager';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import { emitPushStateChange } from '@/lib/push-events';
import { emailKeyFor } from '@/lib/thread-utils';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { createTabEmailStore, type TabEmailStore } from '@/stores/email/tab-store';
import { useSettingsStore } from '@/stores/settings-store';

// A folder in a tab of its own has the Mail tab's list over a store of its own: what the
// user does there is its own, the messages and folders are the account's.

const rights = { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true };
const folder = (id: string, role: string | null, accountId: string, unread = 0) => ({ id, name: role ?? id, role, sortOrder: 0, accountId, totalEmails: 9, unreadEmails: unread, totalThreads: 9, unreadThreads: unread, myRights: rights }) as unknown as Mailbox;
const mail = (id: string, mailboxId: string, keywords: Record<string, boolean> = {}) => ({ id, threadId: `t-${id}`, subject: id, mailboxIds: { [mailboxId]: true }, keywords, receivedAt: '2026-12-01T10:00:00Z', from: [], to: [], size: 1, preview: '', hasAttachment: false }) as unknown as Email;
const page = (emails: Email[], state = 's1') => ({ emails, total: emails.length, hasMore: false, state });
const ids = (store: { getState: () => { emails: Email[] } }) => store.getState().emails.map((e) => e.id);

let a: ClientDouble, b: ClientDouble, tab: TabEmailStore, stop: () => void;
const main = () => useEmailStore.getState();
const own = () => tab.store.getState();
const open = (login: string, mailboxId: string) => { tab = createTabEmailStore(useEmailStore, { login, mailboxId }); stop = tab.follow(); };

beforeEach(() => {
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
  forgetFolderLists();
  clearAllHooks();
  // Both logins number their folders and messages alike.
  a = makeClientDouble({ getAccountId: () => 'acc-a', getEmails: vi.fn(async (box?: string) => page(box === 'work' ? [mail('w1', 'work'), mail('w2', 'work')] : [mail('i1', 'inbox'), mail('i2', 'inbox')])), markAsRead: vi.fn(async () => {}), toggleStar: vi.fn(async () => {}) } as never);
  b = makeClientDouble({ getAccountId: () => 'acc-b', getEmails: vi.fn(async () => page([mail('i1', 'inbox')])) } as never);
  const clients: Record<string, ClientDouble> = { a, b };
  useAuthStore.setState({ isAuthenticated: true, activeAccountId: 'a', client: a as never, getClientForAccount: ((login: string) => clients[login]) as never });
  useEmailStore.setState({ mailboxes: [folder('inbox', 'inbox', 'acc-a', 2), folder('work', null, 'acc-a', 2)], accountMailboxes: { b: [folder('inbox', 'inbox', 'acc-b', 1)] }, selectedMailbox: 'inbox' });
});
afterEach(() => { stop?.(); useAuthStore.setState(useAuthStore.getInitialState(), true); });

describe("a folder's own list", () => {
  it('has its own rows, selection, search and open message', async () => {
    open('a', 'work');
    await Promise.all([main().fetchEmails(a, 'inbox'), own().fetchEmails(a, 'work')]);
    expect([ids(useEmailStore), ids(tab.store)]).toEqual([['i1', 'i2'], ['w1', 'w2']]);
    own().selectEmail(own().emails[1]);
    own().setSearchQuery('budget');
    own().toggleEmailSelection(own().emails[0]);
    expect([main().selectedEmailKeys.size, main().selectedEmail, main().searchQuery]).toEqual([0, null, '']);
    main().selectAllEmails();
    expect([...own().selectedEmailKeys]).toEqual([emailKeyFor(own().emails[0])]);
  });

  it('loads beside the other: a newer request in one drops nothing in the other', async () => {
    const answers: Record<string, (value: unknown) => void> = {};
    vi.mocked(a.getEmails).mockImplementation(((box: string) => new Promise((resolve) => { answers[box] = resolve; })) as never);
    open('a', 'work');
    const loads = [own().fetchEmails(a, 'work'), main().fetchEmails(a, 'inbox')];
    await vi.waitFor(() => expect(Object.keys(answers)).toHaveLength(2));
    answers.inbox(page([mail('i1', 'inbox')]));
    answers.work(page([mail('w1', 'work')]));
    await Promise.all(loads);
    expect([ids(useEmailStore), ids(tab.store)]).toEqual([['i1'], ['w1']]);
    // The same for refreshes of both at once.
    const refreshes = [own().refreshCurrentMailbox(a), main().refreshCurrentMailbox(a)];
    await vi.waitFor(() => expect(vi.mocked(a.getEmails)).toHaveBeenCalledTimes(4));
    answers.inbox(page([mail('i2', 'inbox')]));
    answers.work(page([mail('w2', 'work')]));
    await Promise.all(refreshes);
    expect([ids(useEmailStore), ids(tab.store)]).toEqual([['i2'], ['w2']]);
  });
});

describe('what all of them share', () => {
  it('is the folders and their counts, whoever changes them', async () => {
    open('a', 'work');
    await own().fetchEmails(a, 'work');
    await own().markAsRead(a, 'w1', true);
    const unread = (state: { mailboxes: Mailbox[] }) => state.mailboxes.find((mb) => mb.id === 'work')!.unreadEmails;
    expect([unread(main()), unread(own())]).toEqual([1, 1]);
    useEmailStore.setState({ mailboxes: [folder('work', null, 'acc-a', 7)] });
    expect(unread(own())).toBe(7);
  });

  it('is what was read and starred, in every list that has the message, of that account only', async () => {
    open('a', 'inbox');
    await Promise.all([main().fetchEmails(a, 'inbox'), own().fetchEmails(a, 'inbox')]);
    const other = createTabEmailStore(useEmailStore, { login: 'b', mailboxId: 'inbox' });
    const stopOther = other.follow();
    await other.store.getState().fetchEmails(a, 'inbox');
    expect(ids(other.store)).toEqual(['i1']);
    await own().toggleStar(a, 'i1');
    const starred = (store: { getState: () => { emails: Email[] } }) => !!store.getState().emails.find((e) => e.id === 'i1')!.keywords?.$flagged;
    expect([starred(tab.store), starred(useEmailStore), starred(other.store)]).toEqual([true, true, false]);
    await main().toggleStar(a, 'i1');
    expect([starred(tab.store), starred(useEmailStore)]).toEqual([false, false]);
    stopOther();
  });

  it("is what was read, also beside another account's message with the same id", async () => {
    open('a', 'inbox');
    await own().fetchEmails(a, 'inbox');
    const of = (login: string) => ({ ...mail('i1', 'inbox'), sourceClientAccountId: login, sourceAccountId: `acc-${login}` });
    useEmailStore.setState({ isUnifiedView: true, unifiedRole: 'inbox', emails: [of('a'), of('b')] });
    await main().markAsRead(a, 'i1', true, emailKeyFor(of('a')));
    expect(own().emails.find((e) => e.id === 'i1')!.keywords?.$seen).toBe(true);
  });
});

// Both logins and the shared account number their messages and folders alike: only the
// tab's own login and account may hear of what is done in it.
describe.each([
  { of: 'another login', login: 'b', mailboxId: 'inbox', account: undefined, client: () => b },
  { of: 'a shared account', login: 'a', mailboxId: 'team:inbox', account: 'team', client: () => a },
])('what is done in a folder of $of', ({ login, mailboxId, account, client }) => {
  const shared = (id: string, role: string) => ({ ...folder(`team:${id}`, role, 'team'), originalId: id, isShared: true }) as Mailbox;
  const target = (role: string) => (account ? `team:${role}` : role);
  beforeEach(async () => {
    const list = (id: string) => [folder('inbox', 'inbox', id, 2), folder('trash', 'trash', id), folder('archive', 'archive', id), folder('work', null, id)];
    useEmailStore.setState({ mailboxes: [...list('acc-a'), shared('inbox', 'inbox'), shared('trash', 'trash'), shared('archive', 'archive')], accountMailboxes: { b: list('acc-b') } });
    await main().fetchEmails(a, 'inbox');
    open(login, mailboxId);
    await own().fetchEmails(a, mailboxId);
    expect(ids(tab.store)).toContain('i1');
  });
  const moves = (double: ClientDouble) => [double.moveToTrash, double.moveEmail, double.batchMoveEmails, double.batchArchiveEmails, double.batchDeleteEmails, double.deleteEmail].flatMap((method) => (method ? vi.mocked(method).mock.calls : []));

  it.each(['delete', 'move', 'batch'])('goes there: %s', async (how) => {
    const { selectedEmailKeys: ticks } = main();
    // A batch reads the folder again.
    vi.mocked(client().getEmails).mockResolvedValue(page([], 's2') as never);
    if (how === 'delete') await own().deleteEmail(a, 'i1');
    if (how === 'move') await own().moveToMailbox(a, 'i1', target('archive'));
    if (how === 'batch') { own().toggleEmailSelection(own().emails[0]); await own().batchMoveToMailbox(a, target('archive')); }
    const done = moves(client());
    expect(done).toHaveLength(1);
    if (account) expect(JSON.stringify(done[0])).toContain('"team"');
    else expect(moves(a)).toEqual([]);
    expect(ids(tab.store)).not.toContain('i1');
    // The namesake in the Mail tab stays, and what is ticked there.
    expect(ids(useEmailStore)).toContain('i1');
    expect(main().selectedEmailKeys).toBe(ticks);
  });
});

describe('its account', () => {
  it('is the one it was opened for, whichever is active', async () => {
    open('b', 'inbox');
    await own().fetchEmails(a, 'inbox');
    expect(b.getEmails).toHaveBeenCalled();
    expect(a.getEmails).not.toHaveBeenCalled();
    useAuthStore.setState({ activeAccountId: 'b', client: b as never });
    expect(own().viewingAccountId).toBeNull();
    useAuthStore.setState({ activeAccountId: 'a', client: a as never });
    expect(own().viewingAccountId).toBe('b');
    await own().refreshCurrentMailbox(a);
    expect(a.getEmails).not.toHaveBeenCalled();
  });

  it('reads the folder on its way again when that login becomes the active one, also after a delete said that nothing loads', async () => {
    useAuthStore.setState({ activeAccountId: 'b', client: b as never });
    open('a', 'inbox');
    await own().fetchEmails(b, 'inbox');
    own().selectMailbox('work');
    let answer: (value: unknown) => void = () => {};
    vi.mocked(a.getEmails).mockImplementationOnce((() => new Promise((resolve) => { answer = resolve; })) as never);
    const loading = own().fetchEmails(b, 'work');
    tab.store.setState({ isLoading: false });
    clearAllStores();
    useAuthStore.setState({ activeAccountId: 'a', client: a as never });
    answer(page([mail('w1', 'work')]));
    await loading;
    await vi.waitFor(() => expect(ids(tab.store)).toEqual(['w1', 'w2']));
    expect(own().oldRows).toBe(false);
  });

  it('is the one whose pushes it follows', async () => {
    open('b', 'inbox');
    await own().fetchEmails(a, 'inbox');
    vi.mocked(b.getEmails).mockResolvedValue(page([mail('new', 'inbox'), mail('i1', 'inbox')], 's2') as never);
    emitPushStateChange({ '@type': 'StateChange', changed: { 'acc-a': { Email: 's9' } } } as never, a as never, 'active');
    emitPushStateChange({ '@type': 'StateChange', changed: { 'acc-b': { Email: 's2' } } } as never, b as never, 'background' as never);
    await vi.waitFor(() => expect(ids(tab.store)).toEqual(['new', 'i1']));
    expect(a.getEmails).not.toHaveBeenCalled();
    stop();
    emitPushStateChange({ '@type': 'StateChange', changed: { 'acc-b': { Email: 's3' } } } as never, b as never, 'background' as never);
    await new Promise((r) => setTimeout(r, 10));
    expect(b.getEmails).toHaveBeenCalledTimes(2);
  });
});
