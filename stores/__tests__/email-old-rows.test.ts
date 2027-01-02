import { beforeEach, describe, expect, it, vi } from 'vitest';
import { folderToEmpty } from '@/lib/__tests__/helpers/folder-to-empty';
import { makeClientDouble, type ClientDouble } from '@/lib/__tests__/helpers/client-double';
import { restoreAccount, snapshotAccount } from '@/lib/account-state-manager';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import { UNIFIED_MAILBOX_IDS, type Email } from '@/lib/jmap/types';
import { mailOrigin, markOrigin } from '@/lib/mail-origin';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { saveTagEdit } from '@/lib/rename-tag';
import type { UnifiedAccountClient } from '@/lib/unified-mailbox';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { hasOldRows, openListKey } from '@/stores/email/list-requests';
import { resolveSelectedEmails } from '@/stores/email/source-batches';
import { usePolicyStore } from '@/stores/policy-store';
import { useSettingsStore } from '@/stores/settings-store';
import { makeEmail, makeMailbox } from './helpers/mail-rows';

// Opening another folder leaves the rows of the one before in the list until
// its own are in. While they load, the old ones can't be used, and once that
// request ends, whatever ends it, they are gone and nothing is locked.

const rows = (folder: string, count = 3) => Array.from({ length: count }, (_, i) => makeEmail({
  id: `${folder}-${i}`, threadId: `t-${folder}-${i}`, receivedAt: new Date(Date.UTC(2026, 10, 28, 0, -i)).toISOString(), mailboxIds: { [folder]: true },
}));
const folders = [
  makeMailbox({ id: 'inbox', role: 'inbox', accountId: 'me' }),
  makeMailbox({ id: 'projects', name: 'Projects', accountId: 'me' }),
  makeMailbox({ id: 'trash', role: 'trash', accountId: 'me' }),
];

let client: ClientDouble;
let next: Email[];
/** Lets the requests for a list on their way answer, or fail. */
let answers: Array<(error?: Error) => void>;
const answer = async (error?: Error) => { for (const give of answers.splice(0)) give(error); await vi.waitFor(() => expect(answers).toEqual([])); };
/** Answers whatever `loading` asks for until it is done. */
const finish = async (loading: Promise<unknown>) => {
  let over = false;
  void loading.finally(() => { over = true; });
  await vi.waitFor(() => { for (const give of answers.splice(0)) give(); expect(over).toBe(true); });
};
const store = () => useEmailStore.getState();
/** Whether the rows can't be ticked: neither one, a range, on from one, nor all. */
const isLocked = () => {
  const locked = hasOldRows(store());
  const [first, second = first] = store().emails;
  const ticks = [() => store().toggleEmailSelection(first), () => store().selectRangeEmails(second), () => store().extendSelection(1), () => store().selectAllEmails()];
  const ticked = first ? ticks.map((tick) => { store().clearSelection(); tick(); return store().selectedEmailKeys.size > 0; }) : [];
  expect(ticked).toEqual(first ? Array(4).fill(!locked) : []);
  store().clearSelection();
  return locked;
};
const page = () => new Promise<{ emails: Email[]; hasMore: boolean; total: number; state: string }>((resolve, reject) => {
  answers.push((error) => (error ? reject(error) : resolve({ emails: next.map((email) => ({ ...email })), hasMore: false, total: next.length, state: 's1' })));
});
const accounts = () => [{ accountId: 'login', accountLabel: 'Me', client, mailboxes: folders, clientAccountId: 'login', jmapAccountId: 'me' }] as unknown as UnifiedAccountClient[];
const open = (id: string) => () => store().selectMailbox(id);
const load = (id = 'projects', opts?: { background: boolean }) => store().fetchEmails(client, id, opts);
const listed = () => store().emails.map((email) => email.id);

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  forgetFolderLists();
  clearAllHooks();
  next = rows('projects');
  answers = [];
  client = makeClientDouble({ getMailboxes: async () => folders, getAllMailboxes: async () => folders, getEmails: page, searchEmails: page, advancedSearchEmails: page, queryEmails: page });
  useAuthStore.setState({
    isAuthenticated: true, client, activeAccountId: 'login',
    getClientForAccount: ((id: string) => (id === 'login' || id === 'other' ? client : undefined)) as never,
    getAllConnectedClients: (() => new Map([['login', client]])) as never,
  });
  useSettingsStore.setState({ emailsPerPage: 50 } as never);
  useEmailStore.setState({
    ...useEmailStore.getInitialState(), mailboxes: folders, selectedMailbox: 'inbox', emails: rows('inbox'), totalEmails: 3,
    fetchTagCounts: vi.fn(async () => {}), fetchMailboxes: vi.fn(async () => {}), fetchAccountMailboxes: vi.fn(async () => {}),
  } as never, true);
});

describe('the rows of the folder before are locked while the next list loads', () => {
  it.each<[string, () => void, () => unknown]>([
    ['a folder', open('projects'), () => load()],
    ['a folder of another login', () => store().selectAccountMailbox('other', 'inbox'), () => load('inbox')],
    ['a tag', () => store().selectKeyword('work'), () => store().fetchEmails(client)],
    ['the unified inbox', open(UNIFIED_MAILBOX_IDS.inbox), () => store().fetchUnifiedEmails(accounts(), 'inbox')],
    ['a view over all folders', open('__cross_all__'), () => store().fetchCrossView(accounts(), 'all')],
    ['a search', open('projects'), () => store().searchEmails(client, 'report')],
    ['a search with filters', open('projects'), () => { store().setSearchFilters({ from: 'sam' }); return store().advancedSearch(client); }],
  ])('%s, and usable once it is in', async (_what, leave, start) => {
    leave();
    // In the same tick as the click: no key gets in between.
    const loading = start();
    expect(isLocked()).toBe(true);
    await vi.waitFor(() => expect(answers.length).toBeGreaterThan(0));
    expect(isLocked()).toBe(true);
    await answer();
    await loading;
    expect(listed()).toEqual(['projects-0', 'projects-1', 'projects-2']);
    expect(isLocked()).toBe(false);
    expect(store().oldRows).toBe(false);
  });

  it('also when another action ends the loading state, marks them, or a plugin draws them anew', async () => {
    emailHooks.onEmailsFetched.register('test', (emails: unknown) => (emails as Email[]).map((email) => ({ ...email })));
    store().selectMailbox('projects');
    const loading = load();
    useEmailStore.setState({ isLoading: false });
    expect(isLocked()).toBe(true);
    await store().markAsRead(client, 'inbox-0', true, 'inbox-0');
    expect(store().emails[0].keywords.$seen).toBe(true);
    const before = store().emails;
    window.dispatchEvent(new Event('plugin:rerender-fetched-emails'));
    await vi.waitFor(() => expect(store().emails).not.toBe(before));
    expect(isLocked()).toBe(true);
    await answer();
    await loading;
    expect(isLocked()).toBe(false);
  });

  it('also when the folder before was still loading, and its answer comes first', async () => {
    const before = load('inbox');
    const [first] = answers.splice(0);
    store().selectMailbox('projects');
    const loading = load();
    first();
    await before;
    expect(isLocked()).toBe(true);
    await answer();
    await loading;
    expect(isLocked()).toBe(false);
  });
});

describe('a request that ends without a list', () => {
  const offline = new Error('offline');
  const notInbox = () => { expect(listed().filter((id) => id.startsWith('inbox'))).toEqual([]); expect(isLocked()).toBe(false); };
  /** What the page says for as long as it lasts: that there is nothing, without knowing it, or not. */
  const saysEmpty = () => {
    let said = false;
    const look = () => { const { emails, isLoading, listError, oldRows } = store(); if (emails.length === 0 && !isLoading && !listError && oldRows !== 'loading') said = true; };
    // As the page draws: once the writes of one go are through.
    const stop = useEmailStore.subscribe(() => queueMicrotask(look));
    return () => { stop(); return said; };
  };

  it.each<[string, () => Promise<unknown>]>([
    ['the server can not be reached', async () => { const loading = load(); await answer(offline); await loading; }],
    ['a search can not be read', async () => { store().setSearchMailboxId('projects'); const loading = store().searchEmails(client, 'report'); await answer(offline); await loading; }],
    ['a quiet load can not be read', async () => { const loading = load('projects', { background: true }); await answer(offline); await loading; }],
  ])('shows why, and none of the rows of the folder before, when %s', async (_how, goOn) => {
    useEmailStore.setState({ emailListSync: { state: 's0', accountId: 'me', mailboxId: 'inbox' } });
    store().selectMailbox('projects');
    await goOn();
    notInbox();
    expect(store()).toMatchObject({ emails: [], isLoading: false, listError: 'offline', hasMoreEmails: false, totalEmails: 0, emailListSync: null });
  });

  it.each<[string, () => Promise<unknown>, () => void]>([
    ['a search broken off by typing on', () => store().searchEmails(client, 'report'), () => store().setSearchQuery('reports')],
    ['a search whose filters change', () => { store().setSearchFilters({ from: 'sam' }); return store().advancedSearch(client); }, () => store().setSearchFilters({ from: 'ann' })],
    ['a tag renamed meanwhile', () => { store().selectKeyword('work'); return store().fetchEmails(client); }, () => useEmailStore.setState({ selectedKeyword: 'job' })],
  ])('reads the list again for what is asked by then: %s', async (_what, start, change) => {
    store().selectMailbox('projects');
    const loading = start();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    change();
    const said = saysEmpty();
    await answer();
    await loading;
    notInbox();
    expect(store()).toMatchObject({ emails: [], isLoading: true });
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    await answer();
    await vi.waitFor(() => expect(store().isLoading).toBe(false));
    expect(listed()).toEqual(['projects-0', 'projects-1', 'projects-2']);
    expect(said()).toBe(false);
  });

  it('reads it once more when a second edit breaks off that reading too', async () => {
    store().selectMailbox('projects');
    void store().searchEmails(client, 'report');
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    const said = saysEmpty();
    for (const query of ['reports', 'reports2']) {
      store().setSearchQuery(query);
      const [first] = answers.splice(0);
      first();
      await vi.waitFor(() => expect(answers).toHaveLength(1));
    }
    await answer();
    await vi.waitFor(() => expect(listed()).toEqual(['projects-0', 'projects-1', 'projects-2']));
    expect(said()).toBe(false);
    expect(answers).toEqual([]);
  });

  it('stops saying that it loads when there are no folders to read from', async () => {
    store().selectMailbox('projects');
    const loading = store().searchEmails(client, 'report');
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    store().setSearchQuery('reports');
    useEmailStore.setState({ mailboxes: [] });
    await answer();
    await loading;
    await vi.waitFor(() => expect(store().isLoading).toBe(false));
    expect(store().fetchMailboxes).toHaveBeenCalled();
  });

  it('is read again for another login browsed, also when the active one has no folders yet', async () => {
    useEmailStore.setState({ mailboxes: [], accountMailboxes: { other: folders } });
    store().selectAccountMailbox('other', 'projects');
    const loading = store().searchEmails(client, 'report');
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    store().setSearchQuery('');
    await answer();
    await loading;
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    await answer();
    await vi.waitFor(() => expect(store().isLoading).toBe(false));
    expect(listed()).toHaveLength(3);
  });

  it.each([['quiet', true], ['usual', false]])('does not leave the folder empty once the server is back, after a %s load that failed', async (_how, background) => {
    // The server says what changed since a state, and nothing did.
    Object.assign(client, { getAccountId: () => 'me', hasClientFeature: (feature: string) => feature === 'emailChanges', getEmailChanges: async () => ({ created: [], updated: [], destroyed: [], newState: 's1', hasMoreChanges: false }) });
    next = rows('inbox');
    await finish(load('inbox'));
    store().selectMailbox('projects');
    void load();
    store().selectMailbox('inbox');
    if (!background) forgetFolderLists();
    const failed = load('inbox', { background });
    await vi.waitFor(() => expect(answers.length).toBeGreaterThan(0));
    await answer(offline);
    await failed;
    expect(store()).toMatchObject({ emails: [], listError: 'offline' });
    // As a push or a change of the order asks for it.
    await finish(load('inbox', { background: true }));
    expect(listed()).toEqual(['inbox-0', 'inbox-1', 'inbox-2']);
    store().selectMailbox('projects');
    next = rows('projects');
    await finish(load());
    store().selectMailbox('inbox');
    next = rows('inbox');
    await finish(load('inbox'));
    expect(listed()).toEqual(['inbox-0', 'inbox-1', 'inbox-2']);
  });

  it('leaves the rows of the folder that is open alone while somebody types', async () => {
    const seen = new Set<number>();
    const stop = useEmailStore.subscribe((state) => { seen.add(state.emails.length); });
    const loading = store().searchEmails(client, 'report');
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    store().setSearchQuery('reports');
    await answer();
    await loading;
    stop();
    expect([...seen]).toEqual([3]);
    expect(listed()[0]).toBe('inbox-0');
    expect(answers).toEqual([]);
  });

  it('keeps the rows of the folder that is open when a quiet load of it fails', async () => {
    const loading = load('inbox', { background: true });
    await answer(offline);
    await loading;
    expect(listed()[0]).toBe('inbox-0');
    expect(isLocked()).toBe(false);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['a second load of it takes over', async () => { const loading = [load(), load()]; await answer(); await Promise.all(loading); }],
    ['the folder is deleted meanwhile', async () => {
      const loading = load();
      const deleted = store().deleteMailbox(client, 'projects');
      await vi.waitFor(() => expect(store().selectedMailbox).toBe('inbox'));
      // Not an empty folder: the inbox's list is on its way.
      expect(store()).toMatchObject({ emails: [], oldRows: 'loading' });
      await answer();
      await Promise.all([loading, deleted]);
      await answer();
    }],
    ['the folder is emptied meanwhile', () => store().emptyMailbox(client, 'projects', folderToEmpty(store(), 'projects'))],
  ])('leaves nothing locked when %s', async (_how, goOn) => {
    store().selectMailbox('projects');
    await goOn();
    await vi.waitFor(notInbox);
  });

  it('is not remembered as the list of the folder before', async () => {
    next = rows('inbox');
    await finish(load('inbox'));
    store().selectAccountMailbox('other', 'inbox');
    const loading = store().searchEmails(client, 'report');
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    store().setSearchQuery('');
    await answer();
    await loading;
    store().selectAccountMailbox(null, 'inbox');
    const back = load('inbox');
    expect(listed()).toEqual(['inbox-0', 'inbox-1', 'inbox-2']);
    await finish(back);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['a folder', () => load()],
    ['a search', () => store().searchEmails(client, 'report')],
    ['a search with filters', () => store().advancedSearch(client)],
  ])('leaves nothing locked when the load of %s breaks as it starts', async (_what, start) => {
    store().selectMailbox('projects');
    store().setSearchFilters({ from: 'sam' });
    const stop = useEmailStore.subscribe((state) => { if (state.oldRows === 'loading' && state.isLoadingMore === false) { stop(); throw new Error('broken'); } });
    useEmailStore.setState({ isLoadingMore: true });
    await start().catch(() => {});
    expect(hasOldRows(store())).toBe(false);
  });

  it('does not lock the scheduled messages, which are rows of their own', () => {
    store().selectMailbox('projects');
    void load();
    expect(isLocked()).toBe(true);
    useEmailStore.setState({ isScheduledView: true });
    expect(hasOldRows(store())).toBe(false);
  });

  it('locks nothing when a load is not for the login on screen', async () => {
    store().selectMailbox('projects');
    await store().fetchEmails(makeClientDouble({}), 'projects');
    expect(isLocked()).toBe(false);
  });

  it('a merged view left while it loads is read again when its login comes back', async () => {
    useAccountStore.setState({ accounts: [{ id: 'login', label: 'Me', email: 'me@example.org', isConnected: true }] } as never);
    store().selectMailbox(UNIFIED_MAILBOX_IDS.inbox);
    void store().fetchUnifiedEmails(accounts(), 'inbox');
    snapshotAccount('login');
    restoreAccount('login');
    expect(store()).toMatchObject({ isUnifiedView: true, unifiedRole: 'inbox' });
    await finish(load(UNIFIED_MAILBOX_IDS.inbox, { background: true }));
    expect(listed()).toEqual(['projects-0', 'projects-1', 'projects-2']);
    useAccountStore.setState({ accounts: [] });
  });

  it('at once for a folder opened before', async () => {
    store().selectMailbox('projects');
    await finish(load());
    store().selectMailbox('inbox');
    next = rows('inbox');
    await finish(load('inbox'));
    store().selectMailbox('projects');
    const loading = load();
    expect(listed()[0]).toBe('projects-0');
    expect(isLocked()).toBe(false);
    await finish(loading);
  });
});

describe("a message that isn't of the list opens", () => {
  const from = (account: string) => mailOrigin('https://mail.example.org', 'me', account);
  const linked = () => markOrigin(makeEmail({ id: 'projects-1', threadId: 't-linked', subject: 'linked' }), from('elsewhere'));
  const ticked = () => resolveSelectedEmails(store()).map((email) => email.id);
  beforeEach(() => { next = rows('projects').map((email) => markOrigin(email, from('me'))); });

  it('ticks no row once the list is in', async () => {
    open('projects')();
    const loading = load();
    store().selectEmail(linked());
    store().toggleEmailSelection(linked());
    await finish(loading);
    expect(listed()).toEqual(['projects-0', 'projects-1', 'projects-2']);
    expect(ticked()).toEqual([]);
  });

  it('gives a range no row to start from', async () => {
    open('projects')();
    const loading = load();
    store().selectEmail(linked());
    await finish(loading);
    expect(store().selectedEmail?.subject).toBe('linked');
    expect(store().lastSelectedEmailKey).toBeNull();
  });

  it.each(['beginOpenEmail', 'holdForOpenEmail'] as const)('gives it none when opening failed either, after %s', async (begin) => {
    open('projects')();
    await finish(load());
    store().selectEmail(store().emails[0]);
    store()[begin](linked());
    store().abandonOpenEmail(store().emails[0]);
    store().extendSelection(1);
    expect(ticked()).toEqual(['projects-0', 'projects-1']);
  });
});

describe('nothing builds on rows left of another folder', () => {
  it('a refresh takes none of them over', async () => {
    useEmailStore.setState({ emails: rows('inbox', 60), totalEmails: 60 });
    store().selectMailbox('projects');
    next = [rows('inbox')[0]];
    const refresh = store().refreshCurrentMailbox(client);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    await answer();
    await refresh;
    expect(listed()).toEqual(['inbox-0']);
    expect(store().oldRows).toBe(false);
  });

  it.each<[string, () => unknown]>([
    ['a folder', () => store().loadMoreEmails(client)],
    ['the unified inbox', () => { useEmailStore.setState({ isUnifiedView: true, unifiedRole: 'inbox' }); return store().loadMoreUnifiedEmails(accounts()); }],
  ])('no further page of %s is put below them', async (_what, more) => {
    useEmailStore.setState({ hasMoreEmails: true });
    store().selectMailbox('projects');
    await more();
    expect(client.getEmails).not.toHaveBeenCalled();
    expect(listed()).toHaveLength(3);
  });

  it('a baseline of the folder left and opened again is not taken for them', async () => {
    useEmailStore.setState({ emailListSync: { state: 's0', accountId: 'me', mailboxId: 'inbox' } });
    Object.assign(client, { hasClientFeature: () => true, getAccountId: () => 'me' });
    store().selectMailbox('projects');
    store().selectMailbox('inbox');
    expect(await store().applyEmailDelta(client, 's0')).toBe(false);
    next = rows('inbox');
    const loading = load('inbox', { background: true });
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    await answer();
    await loading;
    expect(store().oldRows).toBe(false);
  });

  it('a login come back to reads its list again, not only what changed in it', async () => {
    useEmailStore.setState({ emailListSync: { state: 's0', accountId: 'me', mailboxId: 'projects' } });
    store().selectMailbox('projects');
    snapshotAccount('login');
    restoreAccount('login');
    expect(isLocked()).toBe(false);
    expect(store().emailListSync).toBeNull();
    const loading = load('projects', { background: true });
    expect(isLocked()).toBe(true);
    await answer();
    await loading;
    expect(store().oldRows).toBe(false);
  });
});

it('tells a tag from a folder, also of a login or folder by that name', () => {
  const place = (login: string, folder: string, tag: string | null, tagAccount: string | null = null) => openListKey({ viewingAccountId: login, selectedMailbox: folder, selectedKeyword: tag, selectedKeywordAccountId: tagAccount });
  const places = [place('login', 'a', null), place('login', 'a', 'a'), place('login', 'tag', null), place('tag', 'a', null), place('tag', 'a', 'a'), place('tag', 'tag', 'tag'), place('login', 'a', 'a', 'team')];
  expect(new Set(places).size).toBe(places.length);
  // The folder behind a tag is not on screen.
  expect(place('login', 'b', 'a')).toBe(place('login', 'a', 'a'));
});

describe('a list that is right is not locked while it loads again', () => {
  it('by a click on its own folder', async () => {
    store().selectMailbox('inbox');
    const loading = load('inbox');
    expect(isLocked()).toBe(false);
    await answer();
    await loading;
  });

  it('by renaming its tag', async () => {
    usePolicyStore.setState({ loaded: true, missing: false });
    useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'red' }] } as never);
    store().selectKeyword('work');
    const loading = store().fetchEmails(client);
    await answer();
    await loading;
    client.migrateKeyword.mockResolvedValue({ migrated: 3, refused: 0 });
    await saveTagEdit(client, 'work', { id: 'job', label: 'Job', color: 'red' } as never);
    expect(store().selectedKeyword).toBe('job');
    expect(store().oldRows).toBe(false);
  });
});
