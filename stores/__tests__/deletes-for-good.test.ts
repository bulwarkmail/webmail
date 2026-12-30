import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clients, everything, put, servers, signInBoth, where, type Account, type Login } from '@/lib/__tests__/helpers/two-logins';
import { SEARCH_SCOPE_ALL_FOLDERS } from '@/lib/search-scope-folders';
import { UNIFIED_MAILBOX_IDS, type Email } from '@/lib/jmap/types';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { emailKeyFor, threadKeyFor } from '@/lib/thread-utils';
import { usePolicyStore } from '@/stores/policy-store';
import { useSettingsStore } from '@/stores/settings-store';
import { buildUnifiedAccountClients, deleteRequest, deletesForGood, invalidateUnifiedMailboxes, resolveSelectedEmails, restoreBatchesFor, unifiedScopeOptions, useEmailStore } from '@/stores/email-store';

// Delete destroys messages that are in the Trash and nowhere else, and only from a list that shows
// it. The folders are those of each message's own login and account; every id here repeats.

const state = () => useEmailStore.getState();
const tick = (...ids: string[]) => { useEmailStore.setState({ selectedEmailKeys: new Set(state().emails.filter((email) => ids.includes(email.id)).map(emailKeyFor)) }); return resolveSelectedEmails(state()); };
/** Opens a folder as the sidebar does; `login`: a second one's, browsed there. */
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
/** What Delete on the ticked rows does. */
const deleteTicked = () => state().batchDelete(clients.me, deletesForGood(resolveSelectedEmails(state())));

beforeEach(async () => {
  signInBoth();
  clearAllHooks();
  invalidateUnifiedMailboxes();
  localStorage.clear();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  usePolicyStore.setState({ isFeatureEnabled: () => true } as never);
  useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false, unifiedCrossAccount: true, includeGroupInUnified: true, disableThreading: false } as never);
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  await state().fetchMailboxes(clients.me);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const PLACES: Array<[string, () => Promise<void>, Login, Account]> = [
  ['the own Trash', () => open('trash'), 'me', 'own'],
  ['a shared mailbox\'s Trash', () => open('team:trash'), 'me', 'team'],
  ['the Trash of a second login', () => open('trash', 'them'), 'them', 'own'],
  ['All Trash, a row of the own account', openAllTrash, 'me', 'own'],
  ['All Trash, a row of the shared mailbox', openAllTrash, 'me', 'team'],
  ['All Trash, a row of the second login', openAllTrash, 'them', 'own'],
  ['All Trash, a row of the second login\'s shared mailbox', openAllTrash, 'them', 'team'],
  ['a search over all folders from the Trash', () => searchEverywhereFrom('trash'), 'me', 'own'],
  ['the same search, a hit in the shared mailbox', () => searchEverywhereFrom('trash'), 'me', 'team'],
];

/** Delete on one row: ticked, and as the reader and the row's menu do it. */
const WAYS: Array<[string, (row: Email) => Promise<boolean>]> = [
  ['ticked', (row) => { useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(row)]) }); return deleteTicked(); }],
  ['alone', (row) => state().deleteEmail(clients.me, row.id, deletesForGood([row]), emailKeyFor(row))],
];

describe.each(PLACES.flatMap(([place, ...at]) => WAYS.map(([way, run]) => [`${place}, ${way}`, ...at, run] as const)))('in %s', (_place, show, login, account, remove) => {
  const elsewhere = (['me', 'them'] as const).flatMap((l) => (['own', 'team'] as const).map((a) => [l, a] as const)).filter(([l, a]) => l !== login || a !== account);
  /** The row of this place's message: the one with this id that its login and account hold. */
  const rowOf = (id: string) => state().emails.find((email) => email.id === id && email.subject === `${login} ${account} ${id}`)!;

  it('a message that is only there is deleted for good, and no other with its id', async () => {
    put('a', ['trash'], { login, account });
    for (const [l, a] of elsewhere) put('a', ['inbox'], { login: l, account: a });
    await show();
    expect(deletesForGood([rowOf('a')])).toBe(true);
    expect(await remove(rowOf('a'))).toBe(true);
    expect(where('a', login, account)).toBeUndefined();
    expect(Object.values(everything())).toEqual(['inbox', 'inbox', 'inbox']);
  });

  it('a message that is in another folder too is not', async () => {
    put('a', ['trash', 'work'], { login, account });
    for (const [l, a] of elsewhere) put('a', ['trash'], { login: l, account: a });
    await show();
    expect(deletesForGood([rowOf('a')])).toBe(false);
    const undo = restoreBatchesFor([rowOf('a')], clients.me);
    expect(await remove(rowOf('a'))).toBe(true);
    expect(Object.values(everything())).toEqual(['trash', 'trash', 'trash', 'trash']);
    expect(rowOf('a').mailboxIds).toEqual({ [account === 'own' ? 'trash' : 'team:trash']: true });
    await state().restoreEmails(clients.me, undo);
    expect(where('a', login, account)!.sort()).toEqual(['trash', 'work']);
  });
});

describe('several messages, not all of them only in the Trash', () => {
  beforeEach(async () => {
    put('a', ['trash']); put('b', ['inbox']); put('c', ['trash', 'work']); put('d', ['trash']);
    put('b', ['trash'], { account: 'team' });
    await state().fetchMailboxes(clients.me);
    await searchEverywhereFrom('trash');
    useEmailStore.setState({ selectedEmailKeys: new Set(state().emails.filter((email) => email.subject?.startsWith('me own') && email.id !== 'd').map(emailKeyFor)) });
  });

  it('go to the Trash together, and Undo puts each back where it was', async () => {
    const ticked = resolveSelectedEmails(state());
    expect(ticked.map((email) => email.id).sort()).toEqual(['a', 'b', 'c']);
    expect(deletesForGood(ticked)).toBe(false);
    expect(deleteRequest(clients.me).leaving).toBeNull();
    const undo = restoreBatchesFor(ticked, clients.me);
    const before = everything();
    expect(await deleteTicked()).toBe(true);
    expect(state().error).toBeNull();
    expect(everything()).toEqual({ ...before, 'me own b': 'trash', 'me own c': 'trash' });
    await state().restoreEmails(clients.me, undo);
    expect(everything()).toEqual(before);
  });

  it('leave those that were there already listed, and the counts of the Trash as they are', async () => {
    const count = (id: string) => state().mailboxes.find((folder) => folder.id === id)!.totalEmails;
    expect([count('trash'), count('inbox'), count('work')]).toEqual([3, 1, 1]);
    await deleteTicked();
    expect(state().emails.filter((email) => email.subject?.startsWith('me own')).map((email) => [email.id, email.mailboxIds])).toEqual([
      ['a', { trash: true }], ['c', { trash: true }], ['d', { trash: true }],
    ]);
    expect([count('trash'), count('inbox'), count('work')]).toEqual([3, 0, 0]);
    expect(state().selectedEmailKeys.size).toBe(0);
  });
});

it('a message in the Trash and in another folder only leaves the Trash that is open', async () => {
  put('a', ['trash', 'work']); put('b', ['trash']);
  await open('trash');
  tick('a', 'b');
  expect(deleteRequest(clients.me).leaving).toBeNull();
  tick('a');
  const { leaving, emails } = deleteRequest(clients.me);
  expect(leaving?.folder.id).toBe('trash');
  await state().removeFromMailbox(clients.me, emails, leaving);
  expect(everything()).toEqual({ 'me own a': 'work', 'me own b': 'trash' });
});

it('is nothing with nothing to delete, except with "Delete permanently"', async () => {
  await open('trash');
  expect(deletesForGood([])).toBe(false);
  expect(deleteRequest(clients.me)).toMatchObject({ emails: [], permanent: false, leaving: null });
  useSettingsStore.setState({ deleteAction: 'permanent' } as never);
  expect(deletesForGood([])).toBe(true);
});

it('counts the members of a conversation the list does not show', async () => {
  put('a', ['trash'], { threadId: 't' }); put('b', ['trash'], { threadId: 't' }); put('c', ['trash'], { threadId: 't2' }); put('s', ['sent'], { threadId: 't2' });
  await open('trash');
  useEmailStore.setState({ emails: state().emails.filter((email) => email.id !== 'b') });
  const [first] = state().emails;
  const members = await state().fetchThreadEmails(clients.me, threadKeyFor(first));
  useEmailStore.setState({ selectedEmailKeys: new Set(members.map(emailKeyFor)) });
  expect(resolveSelectedEmails(state()).map((email) => email.id).sort()).toEqual(['a', 'b']);
  expect(deletesForGood(resolveSelectedEmails(state()))).toBe(true);
  const others = await state().fetchThreadEmails(clients.me, threadKeyFor(state().emails.find((email) => email.id === 'c')!));
  useEmailStore.setState({ selectedEmailKeys: new Set(others.map(emailKeyFor)) });
  expect(deletesForGood(resolveSelectedEmails(state()))).toBe(false);
});

describe('goes by', () => {
  beforeEach(() => { put('a', ['trash']); put('j', ['junk']); put('i', ['inbox']); put('o', ['old']); });

  it('the folder on screen: from the Inbox and from a folder below the Trash nothing is destroyed', async () => {
    await open('inbox'); expect(deletesForGood(tick('i'))).toBe(false);
    await open('old'); expect(deletesForGood(tick('o'))).toBe(false);
    await searchEverywhereFrom('inbox'); expect(deletesForGood(tick('a'))).toBe(false);
  });

  it('"Permanently delete spam" for Junk', async () => {
    await open('junk');
    expect(deletesForGood(tick('j'))).toBe(false);
    useSettingsStore.setState({ permanentlyDeleteJunk: true } as never);
    expect(deletesForGood(tick('j'))).toBe(true);
  });

  it('"Delete permanently" wherever the messages are', async () => {
    useSettingsStore.setState({ deleteAction: 'permanent' } as never);
    await searchEverywhereFrom('inbox');
    expect(deletesForGood(tick('a', 'j', 'i', 'o'))).toBe(true);
    useEmailStore.setState({ mailboxes: [] });
    expect(deletesForGood(tick('i'))).toBe(true);
  });

  it('what is known: with a folder missing from the list, nothing is destroyed', async () => {
    await open('trash');
    const [row] = tick('a');
    expect(deletesForGood([{ ...row, mailboxIds: { trash: true, elsewhere: true } }])).toBe(false);
    expect(deletesForGood([{ ...row, mailboxIds: {} }])).toBe(false);
    expect(deletesForGood([{ ...row, sourceClientAccountId: 'gone', sourceAccountId: 'own' }])).toBe(false);
  });
});

it('goes by the roles of the message\'s own account, where the same id is another folder', async () => {
  servers.them.roles.own = { inbox: 'inbox', trash: null, work: 'trash' };
  put('a', ['trash']); put('a', ['work'], { login: 'them' }); put('b', ['trash'], { login: 'them' });
  await openAllTrash();
  const [mine, theirs] = ['me', 'them'].map((login) => state().emails.find((email) => email.subject === `${login} own a`)!);
  expect([deletesForGood([mine]), deletesForGood([theirs]), deletesForGood([mine, theirs])]).toEqual([true, true, true]);
  expect(deletesForGood([{ ...theirs, mailboxIds: { trash: true } }])).toBe(false);
  await open('trash', 'them');
  expect(deletesForGood(tick('b'))).toBe(false);
});

it('does what the question said for a message in Junk and another folder, with "Permanently delete spam"', async () => {
  put('j', ['junk', 'work']);
  useSettingsStore.setState({ permanentlyDeleteJunk: true } as never);
  await open('junk');
  const [row] = tick('j');
  expect(deletesForGood([row])).toBe(false);
  expect(await state().deleteEmail(clients.me, 'j', false, emailKeyFor(row))).toBe(true);
  expect(where('j')).toEqual(['trash']);
});

it('counts one that was in the Trash already as it was there', async () => {
  put('a', ['trash', 'work']);
  await state().fetchMailboxes(clients.me);
  await open('trash');
  await state().deleteEmail(clients.me, 'a', false, 'a');
  expect(['trash', 'work'].map((id) => state().mailboxes.find((folder) => folder.id === id)!.totalEmails)).toEqual([1, 0]);
});

it('does what the question said, also when the messages moved to the Trash meanwhile', async () => {
  put('a', ['inbox']);
  await searchEverywhereFrom('trash');
  tick('a');
  put('a', ['trash']);
  useEmailStore.setState({ emails: state().emails.map((email) => ({ ...email, mailboxIds: { trash: true } })) });
  expect(await state().batchDelete(clients.me, false)).toBe(true);
  expect(where('a')).toEqual(['trash']);
});
