import { beforeEach, describe, expect, it, vi } from 'vitest';
import { restoreAccount, snapshotAccount } from '@/lib/account-state-manager';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import { UNIFIED_MAILBOX_IDS, type Email, type Mailbox } from '@/lib/jmap/types';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { useAuthStore } from '@/stores/auth-store';
import { hasOldRows, newList, useEmailStore } from '@/stores/email-store';

// Another folder is opened, and its list takes a while. The rows of the one
// before stay until then and can't be used. Whatever ends the wait ends that,
// and leaves none of them behind.

const box = (id: string, role = id) => ({
  id, originalId: id, name: id, role, isShared: false, accountId: 'own', sortOrder: 0, totalEmails: 2, unreadEmails: 0, totalThreads: 2, unreadThreads: 0, isSubscribed: true, myRights: {},
}) as unknown as Mailbox;
const folders = [box('inbox'), box('projects', 'none'), box('trash')];
const mail = (id: string, folder: string) => ({
  id, threadId: `t-${id}`, subject: id, receivedAt: '2026-11-11T10:00:00Z', keywords: {}, mailboxIds: { [folder]: true }, from: [{ email: 's@example.org' }], to: [], size: 1, preview: '', hasAttachment: false,
}) as unknown as Email;
const rows = (folder: string) => ['1', '2'].map((n) => mail(`${folder}-${n}`, folder));

/** What the server was asked and has not answered yet. */
let waiting: Array<{ name: string; folder: unknown; answer: (error?: Error) => void }>;
const client = new Proxy({}, { get: (_target, name: string) => {
  if (name === 'then') return undefined;
  if (name === 'getAccountId' || name === 'getUsername') return () => 'own';
  if (name === 'getServerUrl') return () => 'https://mail.example';
  if (/^(keeps|has|is|supports|get(Session|MaxDelayedSend|AccountCapability))/.test(name)) return () => false;
  if (name === 'getSharedAccounts' || name === 'hiddenMailboxIds') return () => [];
  if (name === 'getEmailChanges') return async () => ({ created: [], updated: [], destroyed: [], newState: 's1', hasMoreChanges: false });
  if (!/^(getEmails|searchEmails|advancedSearchEmails|batchMoveEmails)$/.test(name)) return async () => undefined;
  return (folder: unknown) => new Promise((resolve, reject) => waiting.push({ name, folder, answer: (error) => (error ? reject(error)
    : resolve({ emails: rows(typeof folder === 'string' && folder !== 'report' ? folder : 'found'), hasMore: false, total: 2, state: 's1' })) }));
} }) as never;

const store = () => useEmailStore.getState();
const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
/** How many rows "Select all" takes now. */
const takes = () => { store().clearSelection(); store().selectAllEmails(); const { size } = store().selectedEmailKeys; store().clearSelection(); return size; };
/** Rows in the list that are not the open folder's. */
const strangers = () => store().emails.map(({ id }) => id).filter((id) => !id.startsWith('found') && !id.startsWith(`${store().selectedMailbox}-`));
const answer = async (...given: [] | [Error]) => { waiting.shift()!.answer(...given); await settled(); };
const open = (id: string) => { store().selectMailbox(id); void store().fetchEmails(client, id); };

beforeEach(async () => {
  waiting = [];
  vi.spyOn(console, 'error').mockImplementation(() => {});
  forgetFolderLists();
  clearAllHooks();
  useAuthStore.setState({
    client, activeAccountId: 'me', isAuthenticated: true, getClientForAccount: (() => client) as never, getAllConnectedClients: (() => new Map([['me', client]])) as never,
  } as never);
  useEmailStore.setState({
    ...useEmailStore.getInitialState(), mailboxes: folders, selectedMailbox: 'inbox', emails: rows('inbox'), totalEmails: 2,
    fetchTagCounts: vi.fn(), fetchMailboxes: vi.fn(), fetchAccountMailboxes: vi.fn(), fetchThreadEmailCounts: vi.fn(),
  } as never, true);
});

describe('the rows of the folder before', () => {
  it("can't be used while the next folder loads, and its own can", async () => {
    expect(takes()).toBe(2);
    open('projects');
    expect(takes()).toBe(0);
    store().toggleEmailSelection(store().emails[0]);
    store().selectRangeEmails(store().emails[1]);
    store().extendSelection(1);
    expect(store().selectedEmailKeys.size).toBe(0);
    await answer();
    expect([takes(), store().emails[0].id]).toEqual([2, 'projects-1']);
  });

  it.each<[string, () => Promise<unknown> | unknown, () => Promise<unknown> | unknown]>([
    ['an error', () => open('projects'), () => answer(new Error('timeout'))],
    ['a tag whose list fails', () => { store().selectKeyword('work'); void store().fetchEmails(client); }, () => answer(new Error('timeout'))],
    ['an error of a search', () => { store().selectMailbox('projects'); void store().searchEmails(client, 'report'); }, () => answer(new Error('timeout'))],
    ['an error of a search with filters', () => { store().selectMailbox('projects'); store().setSearchFilters({ from: 'sam' }); void store().advancedSearch(client); }, () => answer(new Error('timeout'))],
    ['an error of a load in the background', () => { store().selectMailbox('projects'); void store().fetchEmails(client, 'projects', { background: true }); }, () => answer(new Error('timeout'))],
    ['a search given up', () => { store().selectMailbox('projects'); void store().searchEmails(client, 'report'); store().setSearchQuery('repor'); }, () => answer()],
    ['another folder that overtakes it and answers last', () => { open('projects'); open('trash'); }, async () => { await answer(); expect(takes()).toBe(0); await answer(); }],
    ['another folder that overtakes it and answers first', () => { open('projects'); open('trash'); }, async () => { waiting.reverse(); await answer(); expect(takes()).toBe(2); await answer(); }],
    ['the folder before, opened again', () => { open('projects'); open('inbox'); }, async () => { await answer(); await answer(); }],
    ['a merged view that is not named yet', () => { store().selectMailbox(UNIFIED_MAILBOX_IDS.inbox); }, async () => { await store().fetchEmails(client, UNIFIED_MAILBOX_IDS.inbox); }],
    ['the refresh after new mail', () => { store().selectMailbox('projects'); useEmailStore.setState({ listRequested: true }); void store().refreshCurrentMailbox(client); }, () => answer()],
    ['a login left and come back to', () => { open('projects'); snapshotAccount('me'); restoreAccount('me'); void store().fetchEmails(client, 'projects', { background: true }); }, async () => { waiting.shift(); await answer(); }],
  ])('leave no list locked, and none of them in it, after %s', async (_what, leave, end) => {
    await leave();
    await settled();
    if (!/not named/.test(_what)) expect(takes()).toBe(0);
    await end();
    await settled();
    expect(hasOldRows(store())).toBe(false);
    expect(takes()).toBe(store().emails.length);
    expect(strangers()).toEqual([]);
    // Nor by the next load of the open folder in the background.
    useEmailStore.setState({ emails: [mail('later', 'projects')], oldRows: false });
    void store().fetchEmails(client, store().selectedMailbox, { background: true });
    expect(takes()).toBe(1);
  });

  it('come in with the next click after a load that failed', async () => {
    store().selectMailbox('projects');
    void store().fetchEmails(client, 'projects', { background: true });
    await answer(new Error('timeout'));
    expect(store().emails).toEqual([]);
    open('projects');
    await answer();
    expect([takes(), store().emails[0].id]).toEqual([2, 'projects-1']);
  });

  it.each([
    ['emptied', () => {}, [] as string[]],
    ['cut down to the message of a link', () => useEmailStore.setState(newList([mail('inbox-1', 'inbox')])), ['inbox-1']],
  ])('make no list look up to date that was %s when its own quiet load failed', async (_how, meanwhile, left) => {
    open('inbox');
    await answer();
    forgetFolderLists();
    open('projects');
    waiting = [];
    store().selectMailbox('inbox');
    meanwhile();
    void store().fetchEmails(client, 'inbox', { background: true });
    await answer(new Error('Too many requests'));
    expect(store().emails.map((email) => email.id)).toEqual(left);
    // The server is back: the next quiet load reads the whole page, not only what changed.
    void store().fetchEmails(client, 'inbox', { background: true });
    await settled();
    expect(waiting.map(({ name }) => name)).toEqual(['getEmails']);
    await answer();
    expect(store().emails.map((email) => email.id)).toEqual(['inbox-1', 'inbox-2']);
  });

  it('are not the ones a search is typed over in the folder that is open', async () => {
    const seen = new Set<number>();
    const stop = useEmailStore.subscribe(({ emails }) => seen.add(emails.length));
    void store().searchEmails(client, 'rep');
    store().setSearchQuery('repo');
    await answer();
    void store().searchEmails(client, 'repor');
    void store().searchEmails(client, 'report');
    await answer();
    await answer();
    stop();
    expect([...seen]).toEqual([2]);
    expect(store().emails[0].id).toBe('found-1');
  });

  it('stay locked when a delete in it is answered first', async () => {
    store().toggleEmailSelection(store().emails[0]);
    const deleted = store().batchDelete(client);
    await settled();
    open('projects');
    waiting.find(({ name }) => name === 'batchMoveEmails')!.answer();
    await deleted;
    expect(store().isLoading).toBe(false);
    expect(takes()).toBe(0);
    waiting.find(({ name }) => name === 'getEmails')!.answer();
    await settled();
    expect([takes(), store().emails[0].id]).toEqual([2, 'projects-1']);
  });

  it('are gone at once from a folder opened before', async () => {
    open('projects');
    await answer();
    open('inbox');
    await answer();
    open('projects');
    expect([takes(), store().emails[0].id]).toEqual([2, 'projects-1']);
  });

  it('are not mixed into the page of a refresh', async () => {
    useEmailStore.setState({ emails: Array.from({ length: 60 }, (_, i) => mail(`inbox-${i}`, 'inbox')), totalEmails: 60 });
    store().selectMailbox('projects');
    void store().refreshCurrentMailbox(client);
    await answer();
    expect(store().emails.map((email) => email.id)).toEqual(['projects-1', 'projects-2']);
  });

  it("are not kept as the list of another login's folder with the same id, nor is their going", async () => {
    open('inbox');
    await answer();
    store().selectAccountMailbox('other', 'inbox');
    void store().searchEmails(client, 'report');
    store().setSearchQuery('');
    await answer();
    expect(store().emails).toEqual([]);
    store().selectAccountMailbox(null, 'inbox');
    void store().fetchEmails(client, 'inbox');
    expect(store().emails.map((email) => email.id)).toEqual(['inbox-1', 'inbox-2']);
  });

  it('are told apart from those of a tag with the id of the folder', async () => {
    open('projects');
    await answer();
    store().selectKeyword('projects');
    void store().fetchEmails(client);
    expect(takes()).toBe(0);
    while (waiting.length > 0) await answer();
    expect(takes()).toBe(store().emails.length);
  });

  it("are no baseline for what a push says of the folder that loads, another login's with the same id", async () => {
    open('inbox');
    await answer();
    store().selectAccountMailbox('other', 'inbox');
    void store().searchEmails(client, 'report');
    store().setSearchQuery('');
    expect(await store().applyEmailDelta(client, 's2')).toBe(false);
  });

  it('are not locked where no list is asked for', () => {
    store().selectMailbox('projects');
    expect(takes()).toBe(2);
  });

  it('are its own again with a click on the folder that is open', () => {
    open('inbox');
    expect(takes()).toBe(2);
  });
});
