import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clients, put, servers, signInBoth, where, type Login } from '@/lib/__tests__/helpers/two-logins';
import { clearAllStores } from '@/lib/account-state-manager';
import { clearAllHooks } from '@/lib/plugin-hooks';
import { emailKeyFor } from '@/lib/thread-utils';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { invalidateUnifiedMailboxes, MessageMovedError, useEmailStore } from '@/stores/email-store';

// After an action in any login, the list and the folders on screen are those of the login on
// screen. Every id repeats in the two logins.

const state = () => useEmailStore.getState();
const settled = () => new Promise((resolve) => setTimeout(resolve, 30));
async function switchTo(login: Login) {
  clearAllStores();
  useAuthStore.setState({ client: clients[login], activeAccountId: login });
  await state().fetchMailboxes(clients[login]);
  useEmailStore.setState({ selectedMailbox: 'inbox' });
  await state().fetchEmails(clients[login], 'inbox');
}
/** What the page asked this login for since: its list, its folders. */
const asked = (login: Login) => servers[login].calls.map(([method]) => method).filter((method) => /^(Email\/query|Mailbox\/(get|query))$/.test(method));
/** Rows and folders on screen are `login`'s, and Delete is for its message. */
async function shows(login: Login) {
  await settled();
  expect(state().error).toBeNull();
  expect([...new Set(state().emails.map((email) => email.subject!.split(' ')[0]))]).toEqual([login]);
  expect(state().mailboxes.find((folder) => folder.id === 'inbox')!.totalEmails).toBe(login === 'me' ? 2 : 3);
  const row = state().emails.find((email) => email.id === 'a')!;
  await state().deleteEmail(useAuthStore.getState().client!, row.id, false, emailKeyFor(row));
  expect([where('a', 'me'), where('a', 'them')]).toEqual(login === 'me' ? [['trash'], ['inbox']] : [['inbox'], ['trash']]);
}
const theirs = { clientAccountId: 'them', email: { keywords: {}, mailboxIds: { inbox: true } } };
const backInInbox = () => [{ client: clients.them, accountId: undefined, points: [{ id: 'z', mailboxIds: { inbox: true }, seen: true }] }];

beforeEach(async () => {
  signInBoth();
  clearAllHooks();
  invalidateUnifiedMailboxes();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  for (const login of ['me', 'them'] as const) { put('a', ['inbox'], { login, seen: false }); put('b', ['inbox'], { login, seen: false }); put('z', ['trash'], { login }); }
  await state().fetchMailboxes(clients.me);
  await state().fetchAccountMailboxes(clients.them, 'them');
  state().selectAccountMailbox(null, 'inbox');
  await state().fetchEmails(clients.me, 'inbox');
  for (const server of Object.values(servers)) server.calls.length = 0;
});
afterEach(() => { clearAllHooks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('with the active login\'s list on screen, in the other login', () => {
  it('Undo leaves it there, and counts in the other login', async () => {
    await state().undoMove(clients.them, backInInbox(), []);
    expect(where('z', 'them')).toEqual(['inbox']);
    await shows('me');
    expect(state().accountMailboxes.them.find((folder) => folder.id === 'inbox')!.totalEmails).toBe(3);
  });

  it('so does the Undo of a move between accounts', async () => {
    const moveBack = vi.fn(async (...args: unknown[]) => { (args[5] as { receipts: unknown[] }).receipts.push({ sourceEmailId: 'y', destEmailId: 'z' }); return true; });
    useEmailStore.setState({ crossAccountMoveEmails: moveBack as never });
    const receipt = { sourceLogin: 'them', sourceJmapAccountId: 'own', sourceEmailId: 'z', destLogin: 'them', destJmapAccountId: 'team', destEmailId: 'y' };
    await state().undoMove(clients.them, backInInbox(), [receipt]);
    expect(moveBack).toHaveBeenCalledTimes(1);
    expect(where('z', 'them')).toEqual(['inbox']);
    await shows('me');
  });

  it('so does a delete for good of a message that is elsewhere by now', async () => {
    const email = { keywords: {}, mailboxIds: { junk: true } };
    await expect(state().deleteEmail(clients.them, 'z', true, undefined, { clientAccountId: 'them', email }, {})).rejects.toThrow(MessageMovedError);
    await shows('me');
  });

  it.each<[string, string, () => Promise<unknown>]>([
    ['a read mark', 'unread', () => state().markAsRead(clients.them, 'b', true, undefined, theirs)],
    ['a star', 'starred', () => state().toggleStar(clients.them, 'b', undefined, theirs)],
  ])('so does %s, in a list sorted by it', async (_mark, criterion, run) => {
    useEmailStore.setState({ listOrder: [{ criterion, direction: 'desc' }] as never });
    await run();
    await settled();
    expect(asked('me')).toContain('Email/query');
    expect(asked('them')).not.toContain('Email/query');
    await shows('me');
  });
});

it('a browsed login\'s list stays its own after Undo in the active one', async () => {
  state().selectAccountMailbox('them', 'inbox');
  await state().fetchEmails(clients.them, 'inbox');
  await state().undoMove(clients.me, [{ client: clients.me, accountId: undefined, points: [{ id: 'z', mailboxIds: { inbox: true }, seen: true }] }], []);
  await settled();
  expect(state().emails.map((email) => email.subject)).toEqual(['them own a', 'them own b']);
  expect(state().mailboxes.find((folder) => folder.id === 'inbox')!.totalEmails).toBe(3);
});

describe('while Undo runs', () => {
  it('a switch leaves the list and the folders to the login switched to', async () => {
    let go = () => {};
    vi.spyOn(clients.me, 'restoreEmails').mockImplementation(() => new Promise<void>((resolve) => { go = resolve; }));
    const undone = state().undoMove(clients.me, [{ client: clients.me, accountId: undefined, points: [{ id: 'z', mailboxIds: { inbox: true }, seen: true }] }], []);
    put('c', ['inbox'], { login: 'them' });
    await switchTo('them');
    servers.me.calls.length = 0;
    go(); await undone;
    expect(asked('me').filter((method) => method === 'Email/query')).toEqual([]);
    await shows('them');
  });

  it('a switch while the list is read leaves the folders to the login switched to', async () => {
    const readFolders = vi.spyOn(clients.them, 'getAllMailboxesWithState');
    let go = () => {};
    useEmailStore.setState({ refreshCurrentMailbox: () => new Promise<void>((resolve) => { go = resolve; }) });
    const undone = state().undoMove(clients.me, backInInbox(), []);
    await vi.waitFor(() => expect(where('z', 'them')).toEqual(['inbox']));
    await settled();
    useAuthStore.setState({ client: clients.them, activeAccountId: 'them' });
    const mine = vi.spyOn(clients.me, 'getAllMailboxesWithState');
    go(); await undone; await settled();
    expect([readFolders.mock.calls.length, mine.mock.calls.length]).toEqual([0, 0]);
  });

  it('a sign-out ends it: nothing is asked for', async () => {
    let go = () => {};
    vi.spyOn(clients.them, 'restoreEmails').mockImplementation(() => new Promise<void>((resolve) => { go = resolve; }));
    const undone = state().undoMove(clients.them, backInInbox(), []);
    useAuthStore.setState({ client: null, activeAccountId: null, isAuthenticated: false, getClientForAccount: (() => undefined) as never, getAllConnectedClients: (() => new Map()) as never });
    go(); await undone; await settled();
    expect([...asked('me'), ...asked('them')]).toEqual([]);
  });
});
