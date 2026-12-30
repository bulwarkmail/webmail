import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clients, everything, put, servers, signInBoth, type Login } from '@/lib/__tests__/helpers/two-logins';
import { clearAllStores } from '@/lib/account-state-manager';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { emailKeyFor } from '@/lib/thread-utils';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { buildUnifiedAccountClients, deleteRequest, emailWriteSource, invalidateUnifiedMailboxes, unifiedScopeOptions, useEmailStore, type DeleteRequest } from '@/stores/email-store';

// A delete goes by what the user was asked about: those messages, their login, account and folder,
// whatever is ticked or on screen once the answer is there.

const state = () => useEmailStore.getState();
const tickAll = () => useEmailStore.setState({ selectedEmailKeys: new Set(state().emails.map(emailKeyFor)) });
async function open(mailboxId: string, login: Login = 'me') {
  if (login !== 'me') await state().fetchAccountMailboxes(clients[login], login);
  state().selectAccountMailbox(login === 'me' ? null : login, mailboxId);
  await state().fetchEmails(clients[login], mailboxId);
}
async function switchLogin() {
  clearAllStores();
  useAuthStore.setState({ client: clients.them, activeAccountId: 'them' });
  await state().fetchMailboxes(clients.them);
  useEmailStore.setState({ selectedMailbox: 'trash' });
  await state().fetchEmails(clients.them, 'trash');
}
/** What the page asks about, and what it does with a yes: for the ticked rows, and for the open message or a row's menu. */
interface Asked { asked: DeleteRequest; yes: () => Promise<boolean> }
const askTicked = (): Asked => {
  const asked = deleteRequest(clients.me);
  return { asked, yes: () => (asked.leaving ? state().removeFromMailbox(clients.me, asked.emails, asked.leaving) : state().batchDelete(clients.me, asked.permanent, asked)) };
};
const askOne = (): Asked => {
  const email = state().emails.find(({ id }) => id === 'a')!, asked = deleteRequest(clients.me, [email]);
  const { clientAccountId, accountId } = emailWriteSource(email, clients.me);
  return { asked, yes: () => (asked.leaving
    ? state().removeFromMailbox(clients.me, asked.emails, asked.leaving)
    : state().deleteEmail(clients.me, email.id, asked.permanent, emailKeyFor(email), { clientAccountId: clientAccountId!, accountId, email })) };
};
/** Rows, ticks and the counts of every folder list there is. */
const screen = () => ({
  rows: state().emails.map((email) => [email.subject, email.mailboxIds]), ticks: [...state().selectedEmailKeys],
  counts: state().mailboxes.map((folder) => [folder.id, folder.totalEmails]),
  theirs: (state().accountMailboxes.them ?? []).map((folder) => [folder.id, folder.totalEmails]),
});

beforeEach(async () => {
  signInBoth();
  clearAllHooks();
  invalidateUnifiedMailboxes();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false, unifiedCrossAccount: true, includeGroupInUnified: true } as never);
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  // The same two messages in every account, in folders of the same ids.
  for (const login of ['me', 'them'] as const) for (const account of ['own', 'team'] as const) { put('a', ['trash', 'work'], { login, account }); put('b', ['trash', 'work'], { login, account }); }
});
afterEach(() => { clearAllHooks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const KINDS = ([
  ['deleted for good', ['trash'], 'trash', undefined],
  ['taken out of the Trash alone', ['trash', 'work'], 'trash', 'work'],
  ['moved to the Trash', ['inbox'], 'inbox', 'trash'],
] as const).flatMap((kind) => ([['ticked', askTicked], ['one message', askOne]] as const).map((way) => [...way, ...kind] as const));
const CHANGES: Array<[string, () => Promise<void> | void]> = [
  ['another account\'s folder is open', () => open('team:trash')],
  ['another login\'s folder is open', () => open('trash', 'them')],
  ['another login is the active one', switchLogin],
  ['All Trash is open', async () => { useEmailStore.setState({ selectedMailbox: '__unified_trash__' }); await state().fetchUnifiedEmails(await buildUnifiedAccountClients(unifiedScopeOptions()), 'trash'); }],
  ['another folder of the account is open', () => open('work')],
];

describe.each(KINDS)('$0: what was asked about is $2', (_way, ask, _kind, folders, shown, ends) => {
  let asked: DeleteRequest, yes: () => Promise<boolean>;
  beforeEach(async () => {
    put('a', [...folders]);
    await state().fetchMailboxes(clients.me);
    await open(shown);
    useEmailStore.setState({ selectedEmailKeys: new Set(['a']) });
    ({ asked, yes } = ask());
    expect(asked).toMatchObject({ permanent: ends === undefined });
    expect(!!asked.leaving).toBe(ends === 'work');
  });

  it.each(CHANGES)('when %s by the time of the answer, and nothing on screen changes', async (_change, change) => {
    await change();
    tickAll();
    const before = everything(), shownBefore = screen();
    expect(await yes()).toBe(true);
    const { 'me own a': _a, ...rest } = before;
    expect(everything()).toEqual(ends ? { ...rest, 'me own a': ends } : rest);
    expect(screen().ticks).toEqual(shownBefore.ticks);
    // Its own row may leave a list that shows it, too; no other one changes.
    const others = (rows: ReturnType<typeof screen>['rows']) => rows.filter(([subject]) => subject !== 'me own a');
    expect(others(screen().rows)).toEqual(others(shownBefore.rows));
    expect(screen().theirs).toEqual(shownBefore.theirs);
    if (useAuthStore.getState().activeAccountId === 'them') expect(screen().counts).toEqual(shownBefore.counts);
    expect(state().error).toBeNull();
  });

  it('and Undo puts it back where it was, from another account\'s list', async () => {
    const before = everything();
    await open('team:trash');
    await yes();
    await state().restoreEmails(clients.me, asked.restore);
    expect(everything()).toEqual(ends ? before : { ...before, 'me own a': undefined });
  });

  it('when others are ticked since: those stay, ticked', async () => {
    put('c', [...folders]); await state().fetchEmails(clients.me, shown);
    useEmailStore.setState({ selectedEmailKeys: new Set(['c']) });
    await yes();
    expect(everything()['me own c']).toBe([...folders].join('+'));
    expect([...state().selectedEmailKeys]).toEqual(['c']);
    expect(state().emails.map((email) => email.id)).toContain('c');
  });

  it('when nothing is ticked any more', async () => {
    state().clearSelection();
    await yes();
    expect(everything()['me own a']).toBe(ends);
  });

  it('not when its login is gone', async () => {
    useAuthStore.setState({ client: null, activeAccountId: null, getClientForAccount: (() => undefined) as never });
    asked.list.client = undefined; if (asked.leaving) asked.leaving.list.client = undefined;
    const before = everything();
    expect(await yes().catch(() => false)).toBe(false);
    expect(everything()).toEqual(before);
  });
});

it.each([['ticked', askTicked], ['one message', askOne]])('counts the folders of the login the messages are in: %s', async (_way, ask) => {
  put('a', ['inbox'], { login: 'them' });
  await state().fetchMailboxes(clients.me);
  await open('inbox', 'them');
  tickAll();
  const mine = screen().counts, theirs = Object.fromEntries(screen().theirs);
  await ask().yes();
  expect(screen().counts).toEqual(mine);
  expect(Object.fromEntries(screen().theirs).inbox).toBe((theirs.inbox as number) - 1);
  expect(servers.me.calls.filter(([method]) => method === 'Email/set')).toEqual([]);
});

it('counts the open message, too, when the list no longer has it', async () => {
  put('a', ['inbox']);
  await state().fetchMailboxes(clients.me);
  await open('inbox');
  const { yes } = askOne();
  useEmailStore.setState({ selectedEmail: state().emails[0], emails: [] });
  const count = (id: string) => state().mailboxes.find((folder) => folder.id === id)!.totalEmails;
  const [inbox, trash] = [count('inbox'), count('trash')];
  await yes();
  expect([count('inbox'), count('trash')]).toEqual([inbox - 1, trash + 1]);
  expect(state().selectedEmail).toBeNull();
});
