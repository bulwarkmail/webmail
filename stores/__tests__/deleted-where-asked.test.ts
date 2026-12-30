import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clients, everything, put, servers, signInBoth, where, type Account, type Login } from '@/lib/__tests__/helpers/two-logins';
import { setOfflineHooks } from '@/lib/jmap/offline-hooks';
import { UNIFIED_MAILBOX_IDS, type Email } from '@/lib/jmap/types';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { SEARCH_SCOPE_ALL_FOLDERS } from '@/lib/search-scope-folders';
import { emailKeyFor, threadKeyFor } from '@/lib/thread-utils';
import { usePolicyStore } from '@/stores/policy-store';
import { useSettingsStore } from '@/stores/settings-store';
import { buildUnifiedAccountClients, deleteRequest, invalidateUnifiedMailboxes, MessageMovedError, unifiedScopeOptions, useEmailStore } from '@/stores/email-store';

// A message is deleted for good where it was when the user was asked. Right before that the server
// says where it is now: still there it goes, else it stays.

const state = () => useEmailStore.getState();
async function open(mailboxId: string, login: Login = 'me') {
  if (login !== 'me') await state().fetchAccountMailboxes(clients[login], login);
  state().selectAccountMailbox(login === 'me' ? null : login, mailboxId);
  await state().fetchEmails(clients[login], mailboxId);
}
async function openAllTrash() {
  useEmailStore.setState({ selectedMailbox: UNIFIED_MAILBOX_IDS.trash });
  await state().fetchUnifiedEmails(await buildUnifiedAccountClients(unifiedScopeOptions()), 'trash');
}
async function searchEverywhereFrom(mailboxId: string) {
  await open(mailboxId);
  useEmailStore.setState({ searchMailboxId: SEARCH_SCOPE_ALL_FOLDERS });
  await state().searchEmails(clients.me, 'plans');
}
const rowOf = (id: string, login: Login = 'me', account: Account = 'own') => state().emails.find((email) => email.subject === `${login} ${account} ${id}`)!;
/** Ticks these rows and deletes them for good, as asked about with them as they were `before`. */
async function deleteAll(rows: Email[], before: () => void = () => {}) {
  useEmailStore.setState({ selectedEmailKeys: new Set(rows.map(emailKeyFor)) });
  const asked = deleteRequest(clients.me);
  before();
  const done = await state().batchDelete(clients.me, true, asked);
  return { done, ...asked.outcome };
}
/** Deletes one for good, as the reader does; what it says when the message stayed. */
async function deleteOne(row: Email, login: Login, account: Account, leave?: () => void) {
  try {
    return await state().deleteEmail(clients.me, row.id, true, emailKeyFor(row), { clientAccountId: login, accountId: account, email: row }, { leave });
  } catch (error) { return error; }
}
const destroys = (login: Login = 'me', account: Account = 'own') => servers[login].calls.filter(([method, args]) => method === 'Email/set' && args.accountId === account).flatMap(([, args]) => args.destroy ?? []);
/** What was asked and written since the list was there, in order. */
const sent = (login: Login = 'me') => servers[login].calls.filter(([method, args]) => method === 'Email/set' || (/^(Email|Mailbox)\/get$/.test(method) && !!args.ids)).map(([method, args]) => `${method} ${(args.destroy ?? args.ids ?? []).join(',')}`);
const quiet = () => { for (const server of Object.values(servers)) server.calls.length = 0; };

beforeEach(async () => {
  signInBoth();
  clearAllHooks();
  invalidateUnifiedMailboxes();
  localStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  usePolicyStore.setState({ isFeatureEnabled: () => true } as never);
  useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false, unifiedCrossAccount: true, includeGroupInUnified: true, disableThreading: false } as never);
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  await state().fetchMailboxes(clients.me);
});
afterEach(() => { setOfflineHooks(null); clearAllHooks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const PLACES: Array<[string, () => Promise<void>, Login, Account]> = [
  ['the own Trash', () => open('trash'), 'me', 'own'],
  ['a shared mailbox\'s Trash', () => open('team:trash'), 'me', 'team'],
  ['the Trash of a second login', () => open('trash', 'them'), 'them', 'own'],
  ['All Trash, a row of the shared mailbox', openAllTrash, 'me', 'team'],
  ['All Trash, a row of the second login', openAllTrash, 'them', 'own'],
  ['a search over all folders', () => searchEverywhereFrom('trash'), 'me', 'own'],
  ['the same search, a hit in the shared mailbox', () => searchEverywhereFrom('trash'), 'me', 'team'],
];
const ACCOUNTS = (['me', 'them'] as const).flatMap((login) => (['own', 'team'] as const).map((account) => [login, account] as const));

describe.each(PLACES)('in %s', (_place, show, login, account) => {
  const named = (folder: string) => ({ [account === 'own' ? folder : `team:${folder}`]: true });
  beforeEach(async () => {
    for (const [l, a] of ACCOUNTS) put('a', ['trash'], { login: l, account: a });
    put('b', ['trash'], { login, account });
    await show();
    quiet();
  });

  it('they are destroyed right after the server said they are there', async () => {
    expect(await deleteAll([rowOf('a', login, account), rowOf('b', login, account)])).toEqual({ done: true, destroyed: 2, moved: 0, gone: 0 });
    expect(sent(login).slice(0, 3)).toEqual(['Email/get a,b', 'Mailbox/get trash', 'Email/set a,b']);
    expect(Object.keys(everything())).toHaveLength(3);
    expect(where('a', login, account)).toBeUndefined();
  });

  it('one that moved stays, shows its new folder and keeps its tick; the other goes', async () => {
    put('a', ['inbox'], { login, account });
    expect(await deleteAll([rowOf('a', login, account), rowOf('b', login, account)])).toEqual({ done: true, destroyed: 1, moved: 1, gone: 0 });
    expect(destroys(login, account)).toEqual(['b']);
    expect(Object.keys(everything())).toHaveLength(4);
    expect(state().error).toBeNull();
    expect(rowOf('a', login, account)?.mailboxIds ?? named('inbox')).toEqual(named('inbox'));
    expect([...state().selectedEmailKeys]).toHaveLength(1);
  });

  it('one alone is destroyed there, and stays when it moved', async () => {
    expect(await deleteOne(rowOf('b', login, account), login, account)).toBe(true);
    expect(where('b', login, account)).toBeUndefined();
    put('a', ['work'], { login, account });
    const said = await deleteOne(rowOf('a', login, account), login, account);
    expect(said).toBeInstanceOf(MessageMovedError);
    expect((said as MessageMovedError).mailboxIds).toEqual(named('work'));
    expect(state().error).toBeNull();
    expect(destroys(login, account)).toEqual(['b']);
    expect(Object.keys(everything())).toHaveLength(4);
  });
});

describe('what the question said holds', () => {
  beforeEach(async () => { put('a', ['trash']); put('b', ['trash']); await searchEverywhereFrom('trash'); quiet(); });

  it('also when the page learned of the move before the yes', async () => {
    const asked = [rowOf('a'), rowOf('b')];
    const learn = () => { put('a', ['inbox']); useEmailStore.setState({ emails: state().emails.map((email) => (email.id === 'a' ? { ...email, mailboxIds: { inbox: true } } : email)) }); };
    expect(await deleteAll(asked, learn)).toMatchObject({ destroyed: 1, moved: 1 });
    put('a', ['trash']); useEmailStore.setState({ emails: [asked[0]] });
    learn();
    expect(await deleteOne(asked[0], 'me', 'own')).toBeInstanceOf(MessageMovedError);
    expect(where('a')).toEqual(['inbox']);
  });

  it('for the folder it was in: one that went from the Trash to Junk stays, though Junk destroys, too', async () => {
    useSettingsStore.setState({ permanentlyDeleteJunk: true } as never);
    const asked = [rowOf('a'), rowOf('b')];
    const learn = () => { for (const id of ['a', 'b']) put(id, ['junk']); useEmailStore.setState({ emails: state().emails.map((email) => ({ ...email, mailboxIds: { junk: true } })) }); };
    expect(await deleteAll([asked[0]], learn)).toMatchObject({ destroyed: 0, moved: 1 });
    expect(await deleteOne(asked[1], 'me', 'own')).toBeInstanceOf(MessageMovedError);
    expect([where('a'), where('b')]).toEqual([['junk'], ['junk']]);
  });

  it('also when the message left the list before the yes', async () => {
    const asked = [rowOf('a')];
    expect(await deleteAll(asked, () => { put('a', ['inbox']); useEmailStore.setState({ emails: [], selectedEmailKeys: new Set() }); })).toMatchObject({ destroyed: 0, moved: 1 });
    expect(where('a')).toEqual(['inbox']);
  });

  it('for the messages it was about: one ticked after it stays, and stays ticked', async () => {
    expect(await deleteAll([rowOf('a')], () => { useEmailStore.setState({ selectedEmailKeys: new Set(state().emails.map(emailKeyFor)) }); })).toMatchObject({ destroyed: 1 });
    expect([where('a'), where('b')]).toEqual([undefined, ['trash']]);
    expect([...state().selectedEmailKeys]).toEqual([emailKeyFor(rowOf('b'))]);
  });

  it('for the folders, not only the Trash among them', async () => {
    put('a', ['trash', 'work']);
    expect(await deleteAll([rowOf('a')])).toMatchObject({ destroyed: 0, moved: 1 });
    expect(await deleteOne(rowOf('b'), 'me', 'own')).toBe(true);
  });

  it('only while the folder is the Trash on the server', async () => {
    servers.me.roles.own.trash = null;
    expect(await deleteAll([rowOf('a')])).toMatchObject({ destroyed: 0, moved: 1 });
    expect(await deleteOne(rowOf('b'), 'me', 'own')).toBeInstanceOf(MessageMovedError);
    expect(destroys()).toEqual([]);
  });

  it('while a plugin is asked: the server is asked after it', async () => {
    emailHooks.onBeforeEmailDelete.register('test', async () => { quiet(); put('a', ['inbox']); return true; });
    expect(await deleteAll([rowOf('a')])).toMatchObject({ destroyed: 0, moved: 1 });
    put('a', ['trash']); useEmailStore.setState({ emails: [{ ...rowOf('b'), id: 'a', subject: 'me own a' }] });
    expect(await deleteOne(rowOf('a'), 'me', 'own')).toBeInstanceOf(MessageMovedError);
    expect(destroys()).toEqual([]);
  });

  it.each([
    ['Junk, with "Permanently delete spam"', { permanentlyDeleteJunk: true }, 'junk'],
    ['the Inbox, with "Delete permanently"', { deleteAction: 'permanent' }, 'inbox'],
  ])('in %s', async (_where, settings, folder) => {
    useSettingsStore.setState(settings as never);
    put('c', [folder]); put('d', [folder]);
    await open(folder);
    put('d', ['work']);
    expect(await deleteAll([rowOf('c'), rowOf('d')])).toMatchObject({ destroyed: 1, moved: 1 });
    expect([where('c'), where('d')]).toEqual([undefined, ['work']]);
  });
});

describe('one that is not on the server any more', () => {
  beforeEach(async () => { put('a', ['trash']); put('b', ['trash']); await open('trash'); delete servers.me.mail.own.a; quiet(); });

  it('leaves the list without a request to destroy it, and is not counted as deleted', async () => {
    expect(await deleteAll([rowOf('a'), rowOf('b')])).toEqual({ done: true, destroyed: 1, moved: 0, gone: 1 });
    expect(destroys()).toEqual(['b']);
    expect(state().emails).toEqual([]);
    expect(state().error).toBeNull();
  });

  it('leaves it, too, when it is the only one', async () => {
    expect(await deleteOne(rowOf('a'), 'me', 'own')).toBe(true);
    expect(destroys()).toEqual([]);
    expect(state().emails.map((email) => email.id)).toEqual(['b']);
  });
});

describe('without a full answer nothing is destroyed', () => {
  const answers: Array<[string, () => void]> = [
    ['the server is away', () => { servers.me.isDown = true; }],
    ['the messages can\'t be read', () => { servers.me.instead = (method, args) => (method === 'Email/get' && args.ids ? 'serverFail' : undefined); }],
    ['the folders can\'t be read', () => { servers.me.instead = (method, args) => (method === 'Mailbox/get' && args.ids ? 'serverUnavailable' : undefined); }],
    ['a message is left out', () => { servers.me.instead = (method) => (method === 'Email/get' ? (said) => ({ ...said, list: (said.list as unknown[]).slice(1) }) : undefined); }],
    ['a folder is left out', () => { servers.me.instead = (method, args) => (method === 'Mailbox/get' && args.ids ? (said) => ({ ...said, list: [] }) : undefined); }],
    ['a message comes without its folders', () => { servers.me.instead = (method) => (method === 'Email/get' ? (said) => ({ ...said, list: (said.list as object[]).map((email) => ({ ...email, mailboxIds: undefined })) }) : undefined); }],
  ];
  beforeEach(async () => { put('a', ['trash']); put('b', ['trash']); put('a', ['trash'], { login: 'them' }); await openAllTrash(); quiet(); });

  it.each(answers)('%s: the other login\'s go, these stay ticked', async (_what, spoil) => {
    spoil();
    expect(await deleteAll([rowOf('a'), rowOf('b'), rowOf('a', 'them')])).toEqual({ done: false, destroyed: 1, moved: 0, gone: 0 });
    expect(state().error).toBeTruthy();
    expect([destroys(), destroys('them')]).toEqual([[], ['a']]);
    expect(everything()).toEqual({ 'me own a': 'trash', 'me own b': 'trash' });
    expect(state().emails.map((email) => email.subject).sort()).toEqual(['me own a', 'me own b']);
    expect(state().selectedEmailKeys.size).toBe(2);
  });

  it.each(answers)('%s: one alone stays, too', async (_what, spoil) => {
    spoil();
    const leave = vi.fn();
    expect(await deleteOne(rowOf('a'), 'me', 'own', leave)).toBeInstanceOf(Error);
    expect(leave).not.toHaveBeenCalled();
    expect(state().error).toBeTruthy();
    expect(destroys()).toEqual([]);
  });

  it('asks the server itself, never the copy on this device', async () => {
    const answer = vi.fn(async () => ({ methodResponses: [['Email/get', { list: [{ id: 'a', mailboxIds: { trash: true } }], notFound: [] }, '0'], ['Mailbox/get', { list: [{ id: 'trash', role: 'trash' }], notFound: [] }, '1']] }));
    setOfflineHooks({ skipNetwork: () => true, answer, noteNetwork: () => {}, record: () => {}, serverGone: async () => true } as never);
    expect(await deleteOne(rowOf('a'), 'me', 'own')).toBeInstanceOf(Error);
    expect(await deleteAll([rowOf('b')])).toMatchObject({ done: false, destroyed: 0 });
    expect(answer).not.toHaveBeenCalled();
  });
});

describe('more messages than one read takes', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];
  beforeEach(async () => {
    for (const id of ids) put(id, ['trash']);
    await open('trash');
    Object.assign(clients.me, { capabilities: { 'urn:ietf:params:jmap:core': { maxObjectsInGet: 2, maxObjectsInSet: 2, maxCallsInRequest: 1 } } });
    quiet();
  });

  it('are read in parts, all of them before the first one goes', async () => {
    vi.mocked(fetch).mockClear();
    expect(await deleteAll(ids.map((id) => rowOf(id)))).toMatchObject({ done: true, destroyed: 5 });
    // One call a request is all this server takes.
    expect(vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(String(init!.body)).methodCalls.length).slice(0, 7)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(sent().slice(0, 7)).toEqual(['Email/get a,b', 'Email/get c,d', 'Email/get e', 'Mailbox/get trash', 'Email/set a,b', 'Email/set c,d', 'Email/set e']);
  });

  it('all stay when a later part fails', async () => {
    servers.me.instead = (method, args) => (method === 'Email/get' && args.ids?.includes('e') ? 'serverFail' : undefined);
    expect(await deleteAll(ids.map((id) => rowOf(id)))).toMatchObject({ done: false, destroyed: 0 });
    expect(destroys()).toEqual([]);
  });
});

it('only those the server destroyed leave the list when it refuses some', async () => {
  put('a', ['trash']); put('b', ['trash']); put('c', ['trash']);
  await open('trash');
  put('c', ['inbox']);
  servers.me.instead = (method, args) => (method === 'Email/set' && args.destroy ? () => { delete servers.me.mail.own.a; put('b', ['trash']); return { destroyed: ['a'], notDestroyed: { b: { type: 'forbidden', description: 'Not yours' } } }; } : undefined);
  expect(await deleteAll([rowOf('a'), rowOf('b'), rowOf('c')])).toEqual({ done: false, destroyed: 1, moved: 1, gone: 0 });
  expect(state().emails.map((email) => email.id)).toEqual(['b', 'c']);
  expect(state().error).toContain('Not yours');
});

it('a member of a conversation goes by its own folders, in the loaded conversation too', async () => {
  put('a', ['trash'], { threadId: 't' }); put('s', ['trash'], { threadId: 't' });
  await open('trash');
  const [first] = state().emails;
  const members = await state().fetchThreadEmails(clients.me, threadKeyFor(first));
  put('s', ['sent'], { threadId: 't' });
  expect(await deleteAll(members)).toMatchObject({ destroyed: 1, moved: 1 });
  expect([...state().threadEmailsCache.values()].flat().map((email) => [email.id, email.mailboxIds])).toEqual([['s', { sent: true }]]);
});

describe('the screen', () => {
  beforeEach(async () => { put('a', ['trash']); put('a', ['inbox'], { account: 'team' }); await open('trash'); });

  it('is left once the destroy is on its way, not before the answer', async () => {
    const at: string[] = [];
    quiet();
    await deleteOne(rowOf('a'), 'me', 'own', () => { at.push(...sent()); });
    expect(at).toEqual(['Email/get a', 'Mailbox/get trash', 'Email/set a']);
  });

  it('is not left when the message stays, and the open message shows its folder', async () => {
    const leave = vi.fn(), row = rowOf('a');
    useEmailStore.setState({ selectedEmail: row });
    put('a', ['inbox']);
    await deleteOne(row, 'me', 'own', leave);
    expect(leave).not.toHaveBeenCalled();
    expect(state().selectedEmail?.mailboxIds).toEqual({ inbox: true });
  });

  it('changes nothing in another account\'s list opened while the server is asked', async () => {
    const row = rowOf('a');
    put('a', ['work']);
    servers.me.instead = (method, args) => {
      if (method !== 'Email/get' || !args.ids) return undefined;
      useEmailStore.setState({ selectedMailbox: 'team:inbox', emails: [{ ...row, subject: 'me team a', mailboxIds: { 'team:inbox': true } }] });
      return undefined;
    };
    expect(await deleteOne(row, 'me', 'own')).toBeInstanceOf(MessageMovedError);
    expect(rowOf('a', 'me', 'team').mailboxIds).toEqual({ 'team:inbox': true });
  });
});
