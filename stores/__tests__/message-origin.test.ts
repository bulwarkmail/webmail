import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { actionKeyFor, mailOrigin, markOrigin, originOf } from '@/lib/mail-origin';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { foreverDelete } from '@/stores/email/deletes';
import { messageRef } from '@/stores/email/routing';
import { restoreBatchesFor } from '@/stores/email/restore-points';
import { useSettingsStore } from '@/stores/settings-store';

// What is done to a message happens where it was read, whatever the list shows by then.
// Each test compares all the mail the server here holds.

type Account = 'own' | 'team' | 'else';
type Stored = { mailboxIds: Record<string, boolean>; keywords: Record<string, boolean> };
const ACCOUNTS: Account[] = ['own', 'team', 'else'];
const FOLDERS: Array<[string, string]> = [['a', 'inbox'], ['b', 'trash'], ['j', 'junk'], ['r', 'archive'], ['p', 'projects']];

let mail: Record<Account, Map<string, Stored>>;
let requests: Array<[login: string, method: string, args: unknown[]]>;
let marked: boolean;
/** Messages of one conversation, for the server's answers. */
let conversation: string[];
/** What a write waits for before the server does it. */
let pause: Promise<void> | undefined;

const folderId = (id: string, account: Account) => (account === 'team' ? `team:${id}` : id);
const box = (id: string, role: string, account: Account) => ({
  id: folderId(id, account), originalId: id, name: role, role, isShared: account === 'team', accountId: account,
  sortOrder: 0, totalEmails: 3, unreadEmails: 3, totalThreads: 3, unreadThreads: 3, isSubscribed: true, myRights: {},
}) as unknown as Mailbox;
const folders = (account: Account) => FOLDERS.map(([id, role]) => box(id, role, account));
const loginOf = (account: Account) => (account === 'else' ? 'other' : 'me');

/** A message as the client reads it from `account`. */
const read = (id: string, account: Account): Email => {
  const stored = mail[account].get(id)!;
  const email = {
    id, threadId: `t${id}`, subject: `${account} ${id}`, receivedAt: `2026-11-11T10:00:0${id.slice(1)}Z`,
    from: [{ email: 'sam@example.org' }], to: [], size: 1, preview: '', hasAttachment: false,
    mailboxIds: { ...stored.mailboxIds }, keywords: { ...stored.keywords },
  } as unknown as Email;
  const own = account === 'else' ? 'else' : 'own';
  return marked ? markOrigin(email, mailOrigin(`https://${own}.example`, own, account)) : email;
};

function makeClient(login: string, own: Account) {
  const at = (id: unknown, account: unknown) => mail[(account as Account) ?? own].get(id as string)!;
  const move = (id: unknown, folder: unknown, account: unknown) => { at(id, account).mailboxIds = { [folder as string]: true }; };
  const seen = (id: unknown, account: unknown, value = true) => { at(id, account).keywords.$seen = value; };
  const patch = (id: unknown, changes: Record<string, unknown>, account: unknown) => {
    for (const [name, value] of Object.entries(changes)) at(id, account).keywords[name.replace('keywords/', '')] = !!value;
  };
  const writes: Record<string, (...a: never[]) => unknown> = {
    moveToTrash: (id, trash, account) => move(id, trash, account),
    moveEmail: (id, folder, account) => move(id, folder, account),
    markAsRead: (id, value, account) => seen(id, account, value),
    toggleStar: (id, value, account) => patch(id, { $flagged: value }, account),
    markAsSpam: (id, account) => move(id, 'j', account),
    undoSpam: (id, folder, account) => move(id, folder, account),
    batchUpdateKeywords: (ids: string[], changes: Record<string, unknown>, account) => ids.forEach((id) => patch(id, changes, account)),
    setKeyword: (id, keyword: string, account) => patch(id, { [keyword]: true }, account),
    batchMarkAsRead: (ids: string[], value, account) => ids.forEach((id) => seen(id, account, value)),
    batchMoveEmails: (ids: string[], folder, account) => ids.forEach((id) => move(id, folder, account)),
    removeEmailsFromMailbox: (ids: string[], folder: string, account) => ids.forEach((id) => { delete at(id, account).mailboxIds[folder]; }),
    batchDeleteEmails: (ids: string[], account) => ids.forEach((id) => mail[(account as Account) ?? own].delete(id)),
    addEmailToMailbox: (id: string, folder: string, account) => { at(id, account).mailboxIds[folder] = true; },
    restoreEmails: (points: Array<{ id: string; mailboxIds?: Record<string, boolean> }>, account) => points.forEach((point) => { at(point.id, account).mailboxIds = { ...point.mailboxIds }; }),
  };
  const plain: Record<string, unknown> = {
    getAccountId: own, getServerUrl: `https://${own}.example`, getUsername: `${login}@example.org`, getSharedAccounts: [], getSession: null,
    keepsServerTextOrder: false, hasCapability: false, hasDelayedSend: false, getAccountCapability: undefined,
  };
  return new Proxy({}, { get: (_target, name: string) => {
    if (name === 'then') return undefined;
    if (name in plain) return () => plain[name];
    return async (...args: unknown[]) => {
      requests.push([login, name, args]);
      if (name === 'getThread') return { id: args[0], emailIds: conversation.length > 0 ? conversation : [String(args[0]).slice(1)] };
      if (name === 'getEmailPlaces') return (args[0] as string[]).map((id) => Object.fromEntries(Object.keys(at(id, args[2]).mailboxIds).map((folder) => [folder, folders((args[2] as Account) ?? own).find((m) => (m.originalId ?? m.id) === folder)?.role ?? null])));
      if (name === 'getEmailFields') return (args[0] as string[]).map((id) => ({ id, ...at(id, args[2]) }));
      // By the ids the server knows, also in an account the login lists under others.
      if (name === 'getMailboxes') return folders((args[0] as Account) ?? own).map((m) => ({ ...m, id: m.originalId, originalId: undefined }));
      if (/^get.*(Emails|Fields)$/.test(name)) return [];
      if (name in writes) await pause;
      return writes[name]?.(...args as never[]);
    };
  } }) as never;
}

let client: never;
const store = () => useEmailStore.getState();
const get = useEmailStore.getState;
/** Opens a folder of `account`, with its rows listed. */
const open = (account: Account, folder = 'a') => {
  if (account === 'else') store().selectAccountMailbox('other', folder);
  else if (store().viewingAccountId) store().selectAccountMailbox(null, folderId(folder, account));
  else store().selectMailbox(folderId(folder, account));
  useEmailStore.setState({ emails: [...mail[account]].filter(([, m]) => m.mailboxIds[folder]).map(([id]) => read(id, account)), isLoading: false } as never);
};
const snapshot = () => JSON.stringify(ACCOUNTS.map((account) => [...mail[account]]));
/** The messages changed since `before`, as `account id`. */
const changedSince = (before: string) => {
  const was = JSON.parse(before) as Array<Array<[string, Stored]>>;
  return ACCOUNTS.flatMap((account, i) => was[i].filter(([id, m]) => JSON.stringify(m) !== JSON.stringify(mail[account].get(id))).map(([id]) => `${account} ${id}`));
};

beforeEach(() => {
  marked = true; requests = []; conversation = []; pause = undefined;
  mail = Object.fromEntries(ACCOUNTS.map((account) => [account, new Map(['m1', 'm2', 'm3'].map((id) => [id, { mailboxIds: { a: true }, keywords: {} }]))])) as never;
  client = makeClient('me', 'own');
  const other = makeClient('other', 'else');
  clearAllHooks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useAuthStore.setState({
    client, activeAccountId: 'me', isAuthenticated: true,
    getClientForAccount: ((id: string) => ({ me: client, other }[id])) as never,
    getAllConnectedClients: (() => new Map([['me', client], ['other', other]])) as never,
  } as never);
  useSettingsStore.setState({ deleteAction: 'trash', disableThreading: true } as never);
  useEmailStore.setState({
    ...useEmailStore.getInitialState(), mailboxes: [...folders('own'), ...folders('team')], accountMailboxes: { other: folders('else') },
    fetchMailboxes: vi.fn(), fetchAccountMailboxes: vi.fn(), fetchTagCounts: vi.fn(), refreshCurrentMailbox: vi.fn(), fetchEmails: vi.fn(),
  } as never, true);
  open('own');
});
afterEach(() => { vi.restoreAllMocks(); clearAllHooks(); });

/** What can be done to one message, as the page calls it for the message it holds. */
const actions: Array<[string, (email: Email, account: Account) => Promise<unknown>, (m: Stored) => boolean]> = [
  ['delete', (e) => store().deleteEmail(client, e.id, false, ...messageRef(get, e)), (m) => !!m.mailboxIds.b],
  ['mark read', (e) => store().markAsRead(client, e.id, true, ...messageRef(get, e)), (m) => m.keywords.$seen],
  ['star', (e) => store().toggleStar(client, e.id, ...messageRef(get, e)), (m) => m.keywords.$flagged],
  ['tag', (e) => store().patchEmailKeywords(client, e.id, { '$label:x': true }, ...messageRef(get, e)), (m) => m.keywords['$label:x']],
  ['archive', (e, account) => { const [key, held] = messageRef(get, e); return store().moveThreadToMailbox(client, e.id, folderId('r', account), key, undefined, held); }, (m) => !!m.mailboxIds.r],
  ['move', (e, account) => { const [key, held] = messageRef(get, e); return store().moveToMailboxCrossAware(client, e.id, folderId('p', account), key, undefined, held); }, (m) => !!m.mailboxIds.p],
  ['mark as spam', (e) => { const [key, held] = messageRef(get, e); return store().markAsSpam(client, e.id, key, held ? { held } : undefined); }, (m) => !!m.mailboxIds.j],
];

/** Where the message was read, and what is on screen when something is done to it. */
const views: Array<[string, Account, (held: Email) => Email | void]> = [
  ['listed', 'own', () => {}],
  ['listed, b', 'team', () => {}],
  ['open, not listed', 'own', (held) => useEmailStore.setState({ emails: [read('m2', 'own')], selectedEmail: held } as never)],
  ['held, b listed', 'own', () => open('team')],
  ['open, a listed', 'team', (held) => { open('own'); useEmailStore.setState({ selectedEmail: held }); }],
  ['held, c listed', 'own', () => open('else')],
  ['held, b listed without saying where it is from', 'own', () => { marked = false; open('team'); marked = true; }],
  ['held, b listed, its own folders without an account', 'own', () => {
    useEmailStore.setState({ mailboxes: [...folders('own').map((folder) => ({ ...folder, accountId: undefined })), ...folders('team')] });
    open('team');
  }],
  ['held, of c', 'else', () => open('own')],
  ['open, with its account named', 'team', (held) => {
    const linked = { ...held, sourceClientAccountId: 'me', sourceAccountId: 'team' };
    open('own');
    useEmailStore.setState({ selectedEmail: linked });
    return linked;
  }],
  ['open, with its account named, c listed', 'own', (held) => {
    const linked = { ...held, sourceClientAccountId: 'me', sourceAccountId: 'own' };
    open('else');
    useEmailStore.setState({ selectedEmail: linked });
    return linked;
  }],
  ['open before its list is in', 'team', (held) => {
    // Rows with other flags are listed until then.
    mail.own.get('m3')!.keywords = { $seen: true, $flagged: true, '$label:x': true };
    open('own');
    store().selectMailbox('team:a');
    useEmailStore.setState({ selectedEmail: held });
  }],
  ['open after its folder went', 'else', (held) => {
    useEmailStore.setState({ accountMailboxes: { other: folders('else').filter((folder) => folder.id !== 'a') }, emails: [], selectedEmail: held });
  }],
  ['listed until the next list is in', 'own', () => store().selectMailbox('team:a')],
  ['listed as a search begins', 'team', () => useEmailStore.setState({ searchQuery: 'invoice' } as never)],
];

describe.each(views)('acts on a message in its account: %s', (_name, account, meanwhile) => {
  it.each(actions)('%s', async (_action, run, isDone) => {
    open(account);
    const row = store().emails[2];
    expect(row.id).toBe('m3');
    const held = meanwhile(row) ?? row;
    const before = snapshot();
    requests.length = 0;
    await run(held, account);
    expect(changedSince(before)).toEqual([`${account} m3`]);
    expect(isDone(mail[account].get('m3')!)).toBe(true);
    expect([...new Set(requests.map(([login]) => login))]).toEqual([loginOf(account)]);
  });
});

describe('with a plugin that takes its time', () => {
  const answersLate = (hook: unknown) => {
    let go!: () => void;
    (hook as { register: (id: string, fn: never) => void }).register('slow', (() => new Promise((resolve) => { go = () => resolve(true); })) as never);
    return () => go();
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
  const ticked = () => useEmailStore.setState({ selectedEmailKeys: new Set(['m2', 'm3']) } as never);
  const cases: Array<[string, keyof typeof emailHooks, () => Promise<unknown>, string[]]> = [
    ['read', 'onBeforeEmailReadStateChange', () => store().markAsRead(client, 'm3', true, 'm3'), ['own m3']],
    ['tag', 'onBeforeEmailKeywordChange', () => store().patchEmailKeywords(client, 'm3', { x: true }, 'm3'), ['own m3']],
    ['answered', 'onBeforeEmailKeywordChange', () => store().markEmailKeyword(client, 'm3', '$answered'), ['own m3']],
    ['spam', 'onBeforeEmailSpamToggle', () => store().markAsSpam(client, 'm3', 'm3'), ['own m3']],
    ['delete', 'onBeforeEmailDelete', () => store().deleteEmail(client, 'm3', false, 'm3'), ['own m3']],
    ['read on several', 'onBeforeEmailReadStateChange', () => { ticked(); return store().batchMarkAsRead(client, true); }, ['own m2', 'own m3']],
    ['delete on several', 'onBeforeEmailDelete', () => { ticked(); return store().batchDelete(client); }, ['own m2', 'own m3']],
    ['move on several', 'onBeforeEmailMove', () => { ticked(); return store().batchMoveToMailbox(client, 'p'); }, ['own m2', 'own m3']],
    ['move by a plugin', 'onBeforeEmailMove', () => store().moveEmailsToMailbox(client, ['m2', 'm3'], 'p'), ['own m2', 'own m3']],
    ['spam on several', 'onBeforeEmailSpamToggle', () => { ticked(); return store().batchMarkAsSpam(client, ['m2', 'm3']); }, ['own m2', 'own m3']],
    ['read on a conversation', 'onBeforeEmailReadStateChange', () => store().markThreadAsRead(client, 'tm3'), ['own m3']],
  ];
  describe.each(['team', 'else'] as const)('%s open by then', (next) => {
    it.each(cases)('%s', async (_action, hook, run, changed) => {
      const go = answersLate(emailHooks[hook]);
      const before = snapshot();
      const done = run();
      await tick();
      open(next);
      const shown = JSON.stringify(store().emails);
      go();
      await done;
      expect(changedSince(before)).toEqual(changed);
      expect(JSON.stringify(store().emails)).toBe(shown);
    });
  });
});

describe('while the server takes its time', () => {
  const several = () => useEmailStore.setState({ selectedEmailKeys: new Set(['m2', 'm3']) } as never);
  const cases: Array<[string, () => Promise<unknown>, string[]]> = [
    ...actions.map(([name, run]): [string, () => Promise<unknown>, string[]] => [name, () => run(store().emails[2], 'own'), ['own m3']]),
    ['delete on several', () => { several(); return store().batchDelete(client); }, ['own m2', 'own m3']],
    ['read on several', () => { several(); return store().batchMarkAsRead(client, true); }, ['own m2', 'own m3']],
    ['star on several', () => { several(); return store().batchSetStarred(client, true); }, ['own m2', 'own m3']],
    ['tag on several', () => { several(); return store().batchSetTag(client, 'x', true); }, ['own m2', 'own m3']],
    ['move on several', () => { several(); return store().batchMoveToMailbox(client, 'p'); }, ['own m2', 'own m3']],
    ['spam on several', () => { several(); return store().batchMarkAsSpam(client, ['m2', 'm3']); }, ['own m2', 'own m3']],
    ['read on a conversation', () => store().markThreadAsRead(client, 'tm3'), ['own m3']],
    ['archive on a conversation', () => { conversation = ['m2', 'm3']; return store().moveThreadToMailbox(client, 'm3', 'r', actionKeyFor(store().emails[2])); }, ['own m2', 'own m3']],
  ];
  it.each(cases)('%s leaves the rows shown by then as they are', async (_name, run, changed) => {
    let answer!: () => void;
    pause = new Promise((resolve) => { answer = resolve; });
    const before = snapshot();
    const done = run();
    await new Promise((resolve) => setTimeout(resolve, 5));
    open('team');
    useEmailStore.setState({ selectedEmail: store().emails[2] });
    const shown = JSON.stringify([store().emails, store().selectedEmail]);
    answer();
    await done;
    expect(changedSince(before)).toEqual(changed);
    expect(JSON.stringify([store().emails, store().selectedEmail])).toBe(shown);
  });
});

it('archives a conversation in its account', async () => {
  conversation = ['m2', 'm3'];
  const held = store().emails[2];
  open('team');
  const before = snapshot();
  const [key, source] = messageRef(get, held);
  await store().moveThreadToMailbox(client, held.id, 'r', key, undefined, source);
  expect(changedSince(before)).toEqual(['own m2', 'own m3']);
});

it('archives a conversation out of the folder it is in', async () => {
  conversation = ['m2', 'm3'];
  for (const id of conversation) mail.else.get(id)!.mailboxIds = { p: true };
  open('else', 'p');
  const held = store().emails[1];
  open('own');
  const before = snapshot();
  const [key, source] = messageRef(get, held);
  await store().moveThreadToMailbox(client, held.id, 'r', key, undefined, source);
  expect(changedSince(before)).toEqual(['else m2', 'else m3']);
});

it('moves a message whose folders were read on their own', async () => {
  open('team');
  const held = store().emails[2];
  open('own');
  await useEmailStore.getInitialState().fetchAccountMailboxes(client, 'team', 'me');
  const before = snapshot();
  const [key, source] = messageRef(get, held);
  await store().moveToMailboxCrossAware(client, held.id, 'team:p', key, undefined, source);
  expect(changedSince(before)).toEqual(['team m3']);
});

it('moves a message while the folders of its login are not in yet', async () => {
  open('team');
  const held = store().emails[2];
  open('own');
  useEmailStore.setState({ mailboxes: [] });
  const before = snapshot();
  const [key, source] = messageRef(get, held);
  await store().moveToMailbox(client, held.id, 'team:p', key, source);
  expect(changedSince(before)).toEqual(['team m3']);
});

describe('named by its key alone', () => {
  const named: Array<[string, (id: string, key: string) => Promise<unknown>]> = [
    ['delete', (id, key) => store().deleteEmail(client, id, false, key)],
    ['mark read', (id, key) => store().markAsRead(client, id, true, key)],
    ['star', (id, key) => store().toggleStar(client, id, key)],
    ['move', (id, key) => store().moveToMailbox(client, id, 'p', key)],
    ['mark as spam', (id, key) => store().markAsSpam(client, id, key)],
  ];
  it.each(named)('a listed row that does not say where it is from is left alone: %s', async (_name, run) => {
    const key = actionKeyFor(store().emails[2]);
    marked = false;
    open('team');
    const shown = JSON.stringify(store().emails);
    const before = snapshot();
    await run('m3', key).catch(() => {});
    expect(changedSince(before).filter((name) => name !== 'own m3')).toEqual([]);
    expect(JSON.stringify(store().emails)).toBe(shown);
  });
});

it('moves a message out of its account when its folder is no longer listed', async () => {
  open('team');
  const held = store().emails[2];
  open('own');
  useEmailStore.setState({ selectedEmail: held, mailboxes: store().mailboxes.filter((folder) => folder.id !== 'team:a') });
  requests.length = 0;
  await store().moveToMailboxCrossAware(client, held.id, 'p', messageRef(get, held)[0]);
  expect(requests.map(([login, method, args]) => [login, method, ...args])).toContainEqual(['me', 'copyEmailAcrossAccounts', 'm3', 'team', 'own', 'p', undefined]);
});

describe('a copy', () => {
  it.each(['team', 'else'] as const)('is of the message picked, in its login (%s)', async (account) => {
    open(account);
    const held = store().emails[2];
    open('own');
    useEmailStore.setState({ selectedEmail: store().emails[2] });
    const before = snapshot();
    const shown = JSON.stringify([store().emails, store().selectedEmail]);
    await store().copyToFolder([held], folderId('p', account));
    expect(changedSince(before)).toEqual([`${account} m3`]);
    expect(JSON.stringify([store().emails, store().selectedEmail])).toBe(shown);
  });

  it('is of the message picked, in another login', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    open('team');
    const held = store().emails[2];
    open('own');
    requests.length = 0;
    // The mail server here has no raw messages.
    await expect(store().copyEmailsToAccount([held], 'other', 'p')).rejects.toThrow();
    expect(requests).toContainEqual(['me', 'getEmail', ['m3', 'team']]);
  });
});

it('counts in the folders of its login', async () => {
  open('else');
  const held = store().emails[2];
  open('own');
  const totals = () => [store().mailboxes, store().accountMailboxes.other].map((list) => list.slice(0, 2).map((folder) => folder.totalEmails));
  useEmailStore.setState({ selectedEmail: held });
  await store().deleteEmail(client, held.id, false, ...messageRef(get, held));
  expect(totals()).toEqual([[3, 3], [2, 4]]);
});

it('unfolds a conversation in its account', async () => {
  store().selectMailbox('team:a');
  requests.length = 0;
  await store().fetchThreadEmails(client, 'tm1');
  expect(requests).toEqual([['me', 'getThreadEmails', ['tm1', 'own']]]);
});

it('deletes messages for good in their account, and takes them off a list the next one never replaced', async () => {
  for (const id of ['m2', 'm3']) mail.own.get(id)!.mailboxIds = { b: true };
  open('own', 'b');
  store().selectMailbox('team:b');
  useEmailStore.setState({ selectedEmailKeys: new Set(['m2']) });
  const before = snapshot();
  await store().batchDelete(client, undefined, foreverDelete(store().emails.filter((email) => email.id === 'm2')));
  expect(changedSince(before)).toEqual(['own m2']);
  expect([store().emails.map((email) => email.id), [...store().selectedEmailKeys]]).toEqual([['m3'], []]);
});

it('takes a message out of folders of its account only', async () => {
  mail.own.get('m1')!.mailboxIds = { a: true, p: true };
  open('own');
  const row = store().emails[0];
  open('else');
  const before = snapshot();
  for (const held of [row, { ...row, sourceClientAccountId: 'me', sourceAccountId: 'own' }]) {
    useEmailStore.setState({ selectedEmail: held });
    expect(await store().removeFromMailbox(client, [held])).toBe(false);
  }
  expect(changedSince(before)).toEqual([]);
});

describe('not spam on an open message that is not listed', () => {
  it.each([
    ['a listed', () => open('own', 'j')],
    ['c listed', () => open('else', 'j')],
  ])('%s', async (_name, show) => {
    for (const account of ACCOUNTS) mail[account].get('m1')!.mailboxIds = { j: true };
    for (const stamps of [{}, { sourceClientAccountId: 'me', sourceAccountId: 'team' }]) {
      mail.team.get('m1')!.mailboxIds = { j: true };
      const held = { ...read('m1', 'team'), ...stamps };
      show();
      useEmailStore.setState({ emails: store().emails.filter((email) => email.id !== 'm1'), selectedEmail: held });
      const before = snapshot();
      const [key, source] = messageRef(get, held);
      await store().undoSpam(client, 'm1', key, source ? { held: source } : undefined);
      expect(changedSince(before)).toEqual(['team m1']);
      expect(mail.team.get('m1')!.mailboxIds).toEqual({ a: true });
    }
  });
});

it('not spam goes to the Inbox of the login, whose own folders name no account', async () => {
  for (const account of ACCOUNTS) mail[account].get('m1')!.mailboxIds = { j: true };
  const held = read('m1', 'own');
  open('team', 'j');
  useEmailStore.setState({ mailboxes: [...folders('own').map((folder) => ({ ...folder, accountId: undefined })), ...folders('team')], selectedEmail: held });
  const before = snapshot();
  const [key, source] = messageRef(get, held);
  await store().undoSpam(client, 'm1', key, source ? { held: source } : undefined);
  expect(changedSince(before)).toEqual(['own m1']);
  expect(mail.own.get('m1')!.mailboxIds).toEqual({ a: true });
});

describe('Undo', () => {
  it.each(['team', 'else'] as const)('puts a message back where it was read, with %s open by then', async (next) => {
    const before = snapshot();
    const email = store().emails[0];
    const restore = restoreBatchesFor(get, [email], client);
    await store().deleteEmail(client, email.id, false, ...messageRef(get, email));
    expect(changedSince(before)).toEqual(['own m1']);
    open(next);
    await store().restoreEmails(client, restore);
    expect(changedSince(before)).toEqual([]);
  });

  it('takes a message out of Junk in its account', async () => {
    const own = store().emails[0];
    await store().markAsSpam(client, 'm1', actionKeyFor(own));
    mail.team.get('m1')!.mailboxIds = { j: true };
    open('team', 'j');
    const before = snapshot();
    await store().undoSpam(client, 'm1', ...[messageRef(get, store().emails[0])[0]]);
    expect(changedSince(before)).toEqual(['team m1']);
    expect(mail.team.get('m1')!.mailboxIds).toEqual({ a: true });
  });
});

describe('the origin of a message', () => {
  it('is the same however its server is written', () => {
    for (const [one, other] of [['https://MAIL.example:443/', 'https://mail.example'], ['https://mail.example/jmap/', 'https://mail.example/jmap'], ['/', ''], ['Mail.example/', 'mail.example']]) {
      expect(mailOrigin(one, 'own', 'team')).toBe(mailOrigin(other, 'own', 'team'));
    }
    expect(mailOrigin('https://mail.example/a', 'own', 'team')).not.toBe(mailOrigin('https://mail.example/b', 'own', 'team'));
  });

  it('goes along with a copy, and is not saved or sent on', () => {
    const email = store().emails[0];
    expect(originOf({ ...email })).toBe(originOf(email));
    expect(originOf(structuredClone(email))).toBeUndefined();
    expect(originOf(JSON.parse(JSON.stringify(email)))).toBeUndefined();
    expect(Object.keys(email)).not.toContain('origin');
  });

  it('is refused once its login is signed out', async () => {
    open('else');
    const held = store().emails[0];
    open('own');
    useAuthStore.setState({ getClientForAccount: ((id: string) => (id === 'me' ? client : undefined)) as never, getAllConnectedClients: (() => new Map([['me', client]])) as never } as never);
    const before = snapshot();
    for (const [, run] of actions) await expect(run(held, 'else')).rejects.toThrow();
    expect(changedSince(before)).toEqual([]);
  });

  it('is the same for a client made again with another spelling of its server', async () => {
    const held = markOrigin({ ...store().emails[0] }, mailOrigin('https://OWN.example:443/', 'own', 'own'));
    const before = snapshot();
    await store().toggleStar(client, held.id, ...messageRef(get, held));
    expect(changedSince(before)).toEqual(['own m1']);
  });

  it('is never made up for a key that names an account and is not listed', async () => {
    const before = snapshot();
    await expect(store().patchEmailKeywords(client, 'm1', { '$label:x': true }, 'other/else:m1')).rejects.toThrow();
    expect(changedSince(before)).toEqual([]);
  });

  // A list saved for the next start doesn't have it.
  it.each(actions)('is not needed: %s on a message without one goes by the open folder', async (_action, run, isDone) => {
    marked = false;
    open('team');
    const before = snapshot();
    await run(store().emails[0], 'team');
    expect(changedSince(before)).toEqual(['team m1']);
    expect(isDone(mail.team.get('m1')!)).toBe(true);
  });
});

describe('with one account', () => {
  const run = async (origin: boolean, act: () => Promise<unknown>) => {
    marked = origin;
    for (const m of mail.own.values()) { m.mailboxIds = { a: true }; m.keywords = {}; }
    useEmailStore.setState({ mailboxes: folders('own'), accountMailboxes: {}, selectedEmail: null, selectedEmailKeys: new Set(['m2', 'm3']) } as never);
    open('own');
    useEmailStore.setState({ selectedEmailKeys: new Set(['m2', 'm3']) } as never);
    requests.length = 0;
    await act();
    return JSON.stringify(requests);
  };
  const several: Array<[string, () => Promise<unknown>]> = [
    ['delete on several', () => store().batchDelete(client)],
    ['read on several', () => store().batchMarkAsRead(client, true)],
    ['move on several', () => store().batchMoveToMailbox(client, 'p')],
    ['archive on several', () => store().batchArchive(client)],
    ['spam on several', () => store().batchMarkAsSpam(client, ['m2', 'm3'])],
    ['star on several', () => store().batchSetStarred(client, true)],
    ['tag on several', () => store().batchSetTag(client, 'x', true)],
  ];
  it.each([...actions.map(([name, act]): [string, () => Promise<unknown>] => [name, () => act(store().emails[0], 'own')]), ...several])('%s asks the server for the same as without an origin', async (_name, act) => {
    const without = await run(false, act);
    expect(JSON.parse(without)).not.toEqual([]);
    expect(await run(true, act)).toBe(without);
  });
});
