import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type React from 'react';
import { JMAPClient } from '@/lib/jmap/client';
import { setOfflineHooks } from '@/lib/jmap/offline-hooks';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { emailKeyFor, threadKeyFor } from '@/lib/thread-utils';
import { MailAskProvider } from '@/components/email/mail-ask';
import { MvListToolbar } from '@/components/email/mv-list-toolbar';
import { useSelectionBatchActions } from '@/components/email/use-selection-batch-actions';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useToastStore } from '@/stores/toast-store';
import { useEmailActions } from '../use-email-actions';

// Several messages are deleted for good where they were when the user was asked. Right
// before that the server says where each of them is now: still there it goes, else it stays.

vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());
vi.mock('@/i18n/catalog-ready', () => ({ isFullCatalogReady: () => true, waitForFullCatalog: async () => {} }));

const ROLES: Record<string, string | null> = { inbox: 'inbox', trash: 'trash', junk: 'junk', sent: 'sent', work: null };
type Account = 'own' | 'team';
type Args = { accountId: Account; ids?: string[]; destroy?: string[]; update?: Record<string, { mailboxIds?: Record<string, boolean> }> };
/** What a server says instead of its answer: a method error, or its answer changed. */
type Instead = (method: string, args: Args, nth: number) => string | ((answer: Record<string, unknown>) => Record<string, unknown>) | undefined;
interface Server { url: string; mail: Record<Account, Record<string, string[]>>; calls: Array<[string, Args]>; requests: string[]; instead: Instead; isDown: boolean }
let servers: Record<'me' | 'them', Server>;
let clients: Record<'me' | 'them', JMAPClient>;

const newServer = (url: string): Server => ({ url, mail: { own: {}, team: {} }, calls: [], requests: [], instead: () => undefined, isDown: false });
const asSet = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, true]));
function answer(at: Server, method: string, args: Args): Record<string, unknown> {
  const { accountId } = args;
  const mail = at.mail[accountId];
  if (method === 'Mailbox/get') {
    const ids = args.ids ?? Object.keys(ROLES);
    return { accountId, state: 's', list: ids.filter((id) => id in ROLES).map((id) => ({ id, name: id, role: ROLES[id], totalEmails: Object.values(mail).filter((folders) => folders.includes(id)).length })), notFound: ids.filter((id) => !(id in ROLES)) };
  }
  if (method === 'Email/get') {
    return { accountId, list: args.ids!.filter((id) => mail[id]).map((id) => ({ id, mailboxIds: asSet(mail[id]) })), notFound: args.ids!.filter((id) => !mail[id]) };
  }
  if (method === 'Email/set') {
    args.destroy?.forEach((id) => { delete mail[id]; });
    for (const [id, { mailboxIds }] of Object.entries(args.update ?? {})) if (mailboxIds) mail[id] = Object.keys(mailboxIds);
    return { accountId, destroyed: args.destroy, updated: args.update && Object.fromEntries(Object.keys(args.update).map((id) => [id, null])) };
  }
  return { accountId, list: [] };
}
const setsOf = (login: 'me' | 'them', account: Account = 'own') => servers[login].calls.filter(([method, args]) => method === 'Email/set' && args.accountId === account).map(([, args]) => args);
const destroyed = (login: 'me' | 'them' = 'me', account: Account = 'own') => setsOf(login, account).flatMap((args) => args.destroy ?? []);
const trashed = (login: 'me' | 'them' = 'me') => setsOf(login).flatMap((args) => Object.keys(args.update ?? {}));

const folderId = (folder: string, account: Account) => (account === 'own' ? folder : `team:${folder}`);
const listed = (account: Account) => Object.entries(ROLES).map(([id, role]) => ({
  id: folderId(id, account), originalId: id, name: id, role: role ?? undefined, accountId: account, isShared: account !== 'own',
  totalEmails: 5, unreadEmails: 0, totalThreads: 5, unreadThreads: 0, isSubscribed: true,
}) as unknown as Mailbox);
/** A message on the server and as the page read it. `from`: the login and account it says it is from, in a list of several. */
function message(id: string, folders: string[], { login = 'me', account = 'own', stamped = false }: { login?: 'me' | 'them'; account?: Account; stamped?: boolean } = {}): Email {
  servers[login].mail[account][id] = folders;
  return {
    id, threadId: `t-${id}`, subject: `${login} ${account} ${id}`, receivedAt: '2026-12-01T10:00:00Z', keywords: { $seen: true }, size: 1, hasAttachment: false,
    from: [{ email: 'sam@example.org' }], to: [], mailboxIds: asSet(folders.map((folder) => folderId(folder, account))),
    ...(stamped ? { sourceClientAccountId: login, sourceAccountId: account } : {}),
  } as unknown as Email;
}
const move = (id: string, folder: string, login: 'me' | 'them' = 'me', account: Account = 'own') => { servers[login].mail[account][id] = [folder]; };

const state = () => useEmailStore.getState();
/** The questions asked, and what happens before the yes. */
let questions: string[];
let meanwhile: () => void;
const ask = {
  confirm: async (options: { title?: string; message?: string } | (() => { title?: string; message?: string })) => {
    const { title, message: text } = typeof options === 'function' ? options() : options;
    questions.push([title, text].filter(Boolean).join(' '));
    meanwhile();
    return true;
  },
  place: (_at: string, row: React.ReactNode) => row, askingAt: null,
} as never;
const notices = () => useToastStore.getState().toasts.map(({ type, title, message: text }) => [type, title, text]);
const run = (action: () => Promise<unknown>) => act(async () => { await action(); });

const showList = (emails: Email[], over: object = {}) => useEmailStore.setState({ emails, selectedEmailKeys: new Set(emails.map(emailKeyFor)), ...over });
/** Delete on the ticked rows, as the selection bar does it. */
const deleteTicked = () => run(renderHook(() => useSelectionBatchActions({
  client: clients.me, ask, disableThreading: true, emails: state().emails, isProcessing: false, later: (fn) => fn(),
  selectedEmailKeys: state().selectedEmailKeys, selectionFolders: { login: 'me', mailboxes: state().mailboxes }, selectionRows: state().selectedEmailKeys.size, setIsProcessing: () => {},
})).result.current.handleBatchDelete);
/** The same in Mountain View's toolbar, which leaves it to the ticks what is deleted. */
const deleteInToolbar = async () => {
  render(<MailAskProvider value={ask}><MvListToolbar loadedCount={2} onRefresh={() => {}} /></MailAskProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  await waitFor(() => expect(notices()).toHaveLength(1));
};
/** Delete on the row of a conversation of these messages. */
const deleteRow = (members: Email[], forGood = false) => {
  const { handleDeleteRow } = renderHook(() => useEmailActions({
    client: clients.me, selectedEmail: null, emails: state().emails, viewMailboxes: state().mailboxes, selectedMailbox: state().selectedMailbox,
    isUnifiedView: state().isUnifiedView, disableThreading: false, isMobile: false, cursorOnly: false, paneConversationView: false, fullscreenReading: false,
    mailLayout: 'split', interfaceLayout: 'classic' as never, conversationThread: null, closePhoneConversation: () => {}, ask,
    moveUnavailableHint: () => undefined, backToList: () => {}, openEmail: async () => {}, showFolders: () => {},
  })).result.current;
  return run(() => handleDeleteRow(members[0], members, forGood));
};
/** The messages as one conversation: the list shows the first one, the others came when it was unfolded. */
const asConversation = (messages: Email[]) => {
  const members = messages.map((email) => ({ ...email, threadId: 't' }));
  useEmailStore.setState({ emails: [members[0]], selectedEmailKeys: new Set(), threadEmailsCache: new Map([[threadKeyFor(members[0]), members]]) });
  return members;
};
const SEARCH = { selectedMailbox: 'inbox', searchQuery: 'plans', searchMailboxId: '' };

beforeEach(() => {
  servers = { me: newServer('https://one.example'), them: newServer('https://two.example') };
  questions = []; meanwhile = () => {};
  clearAllHooks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const at = Object.values(servers).find((server) => String(url).startsWith(server.url))!;
    const { methodCalls } = JSON.parse(String(init.body)) as { methodCalls: [string, Args, string][] };
    at.requests.push(methodCalls.map(([method]) => method).join(' '));
    if (at.isDown) throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify({ sessionState: 's', methodResponses: methodCalls.map(([method, args, tag]) => {
      at.calls.push([method, args]);
      const instead = at.instead(method, args, at.calls.filter(([name]) => name === method).length);
      if (typeof instead === 'string') return ['error', { type: instead }, tag];
      return [method, instead ? instead(answer(at, method, args)) : answer(at, method, args), tag];
    }) }), { status: 200 });
  }));
  const clientOf = (login: 'me' | 'them') => Object.assign(JMAPClient.withBearer(servers[login].url, 'x', `${login}@example.org`), { accountId: 'own', apiUrl: `${servers[login].url}/jmap` });
  clients = { me: clientOf('me'), them: clientOf('them') };
  useToastStore.setState({ toasts: [] });
  useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false, confirmDelete: false, confirmBulkDelete: false, disableThreading: false } as never);
  useAuthStore.setState({
    client: clients.me, activeAccountId: 'me', isAuthenticated: true,
    getClientForAccount: ((login: string) => clients[login as 'me']) as never, getAllConnectedClients: (() => new Map(Object.entries(clients))) as never,
  });
  useEmailStore.setState({
    ...useEmailStore.getInitialState(), selectedMailbox: 'trash', mailboxes: [...listed('own'), ...listed('team')], accountMailboxes: { them: listed('own') },
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchAccountMailboxes: vi.fn().mockResolvedValue(undefined),
    refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined),
  } as never, true);
});
afterEach(() => { cleanup(); setOfflineHooks(null); clearAllHooks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** Core limits of a small server. */
const limit = (login: 'me' | 'them', max: number, maxCallsInRequest = 16) => Object.assign(clients[login], { capabilities: { 'urn:ietf:params:jmap:core': { maxObjectsInGet: max, maxObjectsInSet: max, maxCallsInRequest } } });

it('destroys them all where they were, right after the server said they are there, and counts them', async () => {
  message('older', ['trash']);
  showList(['a', 'b', 'c'].map((id) => message(id, ['trash'])));
  await deleteTicked();
  expect(servers.me.requests.slice(0, 2)).toEqual(['Email/get Mailbox/get', 'Email/set']);
  expect(destroyed()).toEqual(['a', 'b', 'c']);
  expect(notices()).toEqual([['success', '3 emails deleted', undefined]]);
  expect(state().emails).toEqual([]);
  expect(state().mailboxes.find((folder) => folder.id === 'trash')!.totalEmails).toBe(1);
});

describe.each([['at the question', false], ['by the yes', true]])('one that is in another folder %s', (_when, isLater) => {
  const moves = (change: () => void) => { if (isLater) meanwhile = change; else change(); };

  it.each([['the Trash', {}], ['all folders searched', SEARCH]])('stays, with %s on screen, and the next Delete is the ordinary one', async (_list, view) => {
    showList(['a', 'b', 'c'].map((id) => message(id, ['trash'])), view);
    moves(() => move('b', 'inbox'));
    await deleteTicked();
    expect(destroyed()).toEqual(['a', 'c']);
    expect(trashed()).toEqual([]);
    expect(notices()).toEqual([['success', '2 emails deleted', '1 message could not be deleted']]);
    expect(state().emails.map((email) => [email.id, email.mailboxIds])).toEqual([['b', { inbox: true }]]);
    expect([...state().selectedEmailKeys]).toEqual(['b']);

    questions = [];
    await deleteTicked();
    expect(questions).toEqual([]);
    expect([destroyed(), trashed()]).toEqual([['a', 'c'], ['b']]);
  });

  it('stays, also when only the unfolded conversation shows it', async () => {
    const members = asConversation(['a', 'b', 'c'].map((id) => message(id, ['trash'])));
    moves(() => move('b', 'work'));
    await deleteRow(members);
    expect(questions).toEqual([expect.stringMatching(/forever/i)]);
    expect([destroyed(), trashed()]).toEqual([['a', 'c'], []]);
    expect(notices()).toEqual([['success', '2 emails deleted', '1 message could not be deleted']]);
    expect([...state().threadEmailsCache.values()].flat().map((email) => [email.id, email.mailboxIds])).toEqual([['b', { work: true }]]);
  });

  it('stays in the login\'s second account', async () => {
    showList(['a', 'b'].map((id) => message(id, ['trash'], { account: 'team' })), { selectedMailbox: 'team:trash' });
    moves(() => move('a', 'inbox', 'me', 'team'));
    await deleteTicked();
    expect([destroyed('me', 'team'), destroyed()]).toEqual([['b'], []]);
    expect(state().emails.map((email) => [email.id, email.mailboxIds])).toEqual([['a', { 'team:inbox': true }]]);
  });

  it.each([
    ['another login', { login: 'them', stamped: true }], ['another account', { account: 'team', stamped: true }],
  ] as const)('stays, and the one with its id in %s goes', async (_where, from) => {
    const [login, account] = ['login' in from ? from.login : 'me', 'account' in from ? from.account : 'own'] as const;
    showList([message('a', ['trash'], { stamped: true }), message('a', ['trash'], from)], { isUnifiedView: true, unifiedRole: 'trash', selectedMailbox: '__unified_trash__' });
    moves(() => move('a', 'inbox'));
    await deleteTicked();
    expect([destroyed(), destroyed(login, account)]).toEqual([[], ['a']]);
    expect(state().emails.map((email) => [email.subject, email.mailboxIds])).toEqual([['me own a', { inbox: true }]]);
  });

  it.each([
    ['Junk, with "Permanently delete spam"', { permanentlyDeleteJunk: true }, 'junk'], ['the Inbox, with "Delete permanently"', { deleteAction: 'permanent' }, 'inbox'],
  ])('stays: %s', async (_setting, settings, folder) => {
    useSettingsStore.setState(settings as never);
    showList(['a', 'b'].map((id) => message(id, [folder])), { selectedMailbox: folder });
    moves(() => move('a', 'work'));
    await deleteTicked();
    expect([destroyed(), trashed()]).toEqual([['b'], []]);
    expect(state().emails.map((email) => [email.id, email.mailboxIds])).toEqual([['a', { work: true }]]);
  });

  it('all of them stay when all are, and nothing says "deleted"', async () => {
    showList(['a', 'b'].map((id) => message(id, ['trash'])));
    moves(() => { move('a', 'inbox'); move('b', 'work'); });
    await deleteTicked();
    expect(setsOf('me')).toEqual([]);
    expect(notices()).toEqual([['info', '2 messages could not be deleted', undefined]]);
    expect([...state().selectedEmailKeys]).toEqual(['a', 'b']);
  });

  it('says where the only one ticked went', async () => {
    showList([message('a', ['trash'])]);
    moves(() => move('a', 'inbox'));
    await deleteTicked();
    expect(setsOf('me')).toEqual([]);
    expect(notices()).toEqual([['info', 'This message was moved to another folder.', undefined]]);
  });
});

it('goes by each member\'s own folders in a conversation, the sent copy\'s too', async () => {
  useSettingsStore.setState({ deleteAction: 'permanent' } as never);
  const members = asConversation([message('a', ['inbox']), message('b', ['work']), message('c', ['sent']), message('d', ['sent'])]);
  useEmailStore.setState({ selectedMailbox: 'inbox' });
  meanwhile = () => move('d', 'inbox');
  await deleteRow(members);
  expect(destroyed()).toEqual(['a', 'b', 'c']);
  expect([...state().threadEmailsCache.values()].flat().map((email) => [email.id, email.mailboxIds])).toEqual([['d', { inbox: true }]]);
});

describe('in two logins with the same ids', () => {
  const UNIFIED = { isUnifiedView: true, unifiedRole: 'trash', selectedMailbox: '__unified_trash__' };
  const mine = (id: string, ...folders: string[]) => message(id, folders, { stamped: true });
  const theirs = (id: string, ...folders: string[]) => message(id, folders, { login: 'them', stamped: true });
  const subjects = () => state().emails.map((email) => email.subject);

  it('each message does what the question said, by its own login', async () => {
    showList([
      mine('x', 'trash'), mine('y', 'trash'), mine('z', 'inbox'), mine('w', 'trash'),
      theirs('x', 'trash'), theirs('y', 'trash'), theirs('z', 'trash'), theirs('w', 'trash'),
    ], UNIFIED);
    meanwhile = () => { move('y', 'inbox'); move('x', 'inbox', 'them'); delete servers.me.mail.own.w; };
    await deleteTicked();
    expect([destroyed('me'), trashed('me'), destroyed('them'), trashed('them')]).toEqual([['x'], ['z'], ['y', 'z', 'w'], []]);
    // Each login is asked about its own messages, and the folders those were in.
    const asked = (login: 'me' | 'them') => servers[login].calls.slice(0, 2).map(([method, args]) => [method, args.ids]);
    expect(asked('me')).toEqual([['Email/get', ['x', 'y', 'w']], ['Mailbox/get', ['trash']]]);
    expect(asked('them')).toEqual([['Email/get', ['x', 'y', 'z', 'w']], ['Mailbox/get', ['trash']]]);
    expect([subjects(), state().selectedEmailKeys.size]).toEqual([['me own y', 'them own x'], 2]);
    expect(notices()).toEqual([['success', '4 messages deleted forever, 1 moved to Trash', '2 messages could not be deleted']]);
  });

  it('only what each server confirms leaves the list', async () => {
    showList([mine('a', 'trash'), mine('b', 'trash'), theirs('a', 'trash'), theirs('b', 'trash')], UNIFIED);
    servers.them.instead = (method) => (method === 'Email/set' ? (full) => ({ ...full, destroyed: ['b'], notDestroyed: { a: { type: 'forbidden', description: 'Not allowed' } } }) : undefined);
    await deleteTicked();
    expect(subjects()).toEqual(['them own a']);
    expect(notices()).toEqual([['error', '1 message could not be deleted', expect.stringMatching(/^3 emails deleted\. .*Not allowed/)]]);
  });
});

it.each([['the Trash', {}, 'trash'], ['the Inbox, with "Delete permanently"', { deleteAction: 'permanent' }, 'work']])('one the page itself learns of before the yes stays, too: %s', async (_from, settings, folder) => {
  useSettingsStore.setState(settings as never);
  showList(['a', 'b'].map((id) => message(id, [folder])), { selectedMailbox: folder });
  meanwhile = () => { move('b', 'inbox'); useEmailStore.setState({ emails: state().emails.map((email) => (email.id === 'b' ? { ...email, mailboxIds: { inbox: true } } : email)) }); };
  await deleteTicked();
  expect([destroyed(), trashed()]).toEqual([['a'], []]);
  expect(notices()).toEqual([['success', '1 email deleted', '1 message could not be deleted']]);
});

it.each([['the selection bar', () => deleteTicked()], ['the Mountain View toolbar', () => deleteInToolbar()]])('each does what the question said for it: one goes, one stays, one goes to the Trash with Undo, one leaves the Trash (%s)', async (_by, del) => {
  showList([message('goes', ['trash']), message('stays', ['trash']), message('to-trash', ['inbox']), message('leaves', ['trash', 'work'])]);
  meanwhile = () => move('stays', 'inbox');
  await del();
  expect(destroyed()).toEqual(['goes']);
  expect(servers.me.mail.own).toEqual({ stays: ['inbox'], 'to-trash': ['trash'], leaves: expect.any(Array) });
  expect(trashed().sort()).toEqual(['leaves', 'to-trash']);
  expect(notices()).toEqual([['success', expect.stringMatching(/^1 message deleted forever, 1 moved to Trash, 1 removed from /), '1 message could not be deleted']]);
  expect(useToastStore.getState().toasts[0].action).toBeTruthy();
  expect([state().emails.map((email) => email.id), [...state().selectedEmailKeys]]).toEqual([['stays'], ['stays']]);
});

it('one that is gone leaves the list without an error, and is not counted', async () => {
  showList(['a', 'b', 'c'].map((id) => message(id, ['trash'])));
  meanwhile = () => { delete servers.me.mail.own.b; };
  await deleteTicked();
  expect(destroyed()).toEqual(['a', 'c']);
  expect(notices()).toEqual([['success', '2 emails deleted', undefined]]);
  expect(state().emails).toEqual([]);
});

it('says so when all of them are gone', async () => {
  showList(['a', 'b'].map((id) => message(id, ['trash'])));
  meanwhile = () => { servers.me.mail.own = {}; };
  await deleteTicked();
  expect(setsOf('me')).toEqual([]);
  expect(notices()).toEqual([['info', 'This message is no longer available.', undefined]]);
  expect(state().emails).toEqual([]);
});

describe('without an answer for all of them', () => {
  const nothingGoes = () => {
    expect(setsOf('me')).toEqual([]);
    expect(notices()).toEqual([['error', 'Failed to delete email', expect.any(String)]]);
    expect(state().emails.map((email) => [email.id, email.mailboxIds])).toEqual(['a', 'b', 'c'].map((id) => [id, { trash: true }]));
    expect(state().selectedEmailKeys.size).toBe(3);
  };
  beforeEach(() => showList(['a', 'b', 'c'].map((id) => message(id, ['trash']))));

  it.each<[string, () => void]>([
    ['the server is not reached', () => { servers.me.isDown = true; }],
    ['it refuses', () => { servers.me.instead = (method) => (method === 'Email/get' ? 'serverFail' : undefined); }],
    ['it refuses the second part of a long list', () => { limit('me', 2); servers.me.instead = (method, _args, nth) => (method === 'Email/get' && nth === 2 ? 'serverFail' : undefined); }],
    ['it leaves a message out', () => { servers.me.instead = (method) => (method === 'Email/get' ? (full) => ({ ...full, list: (full.list as unknown[]).slice(1) }) : undefined); }],
    ['it leaves the folder out', () => { servers.me.instead = (method) => (method === 'Mailbox/get' ? (full) => ({ ...full, list: [] }) : undefined); }],
  ])('none goes when %s', async (_why, fails) => {
    meanwhile = fails;
    await deleteTicked();
    nothingGoes();
  });

  it('none goes later when the device is offline, and what it holds is not asked', async () => {
    const local = vi.fn(async () => ({ sessionState: 's', methodResponses: [] }));
    setOfflineHooks({ skipNetwork: () => true, answer: local as never, record: () => {}, noteNetwork: () => {}, serverGone: async () => true, blob: async () => null, recordBlob: () => {}, holdUpload: async () => null });
    await deleteTicked();
    nothingGoes();
    expect(local).not.toHaveBeenCalled();
  });
});

it('reads and destroys more than one request takes in parts, all of the reading first', async () => {
  limit('me', 2, 3);
  showList(['a', 'b', 'c', 'd', 'e'].map((id) => message(id, ['trash'])));
  await deleteTicked();
  expect(servers.me.requests.slice(0, 2)).toEqual(['Email/get Email/get Email/get', 'Mailbox/get']);
  const steps = servers.me.calls.map(([method, args]) => [method, (args.ids ?? args.destroy)?.join('')]);
  expect(steps.slice(0, 7)).toEqual([
    ['Email/get', 'ab'], ['Email/get', 'cd'], ['Email/get', 'e'], ['Mailbox/get', 'trash'], ['Email/set', 'ab'], ['Email/set', 'cd'], ['Email/set', 'e'],
  ]);
  expect(notices()).toEqual([['success', '5 emails deleted', undefined]]);
});

it('one account without an answer keeps its messages, the other one goes on, and the notice says both', async () => {
  const rows = [message('a', ['trash'], { stamped: true }), message('a', ['trash'], { login: 'them', stamped: true }), message('b', ['trash'], { login: 'them', stamped: true })];
  showList(rows, { isUnifiedView: true, unifiedRole: 'trash', selectedMailbox: '__unified_trash__' });
  servers.them.isDown = true;
  await deleteTicked();
  expect([destroyed(), setsOf('them')]).toEqual([['a'], []]);
  expect(notices()).toEqual([['error', '2 messages could not be deleted', expect.stringMatching(/^1 email deleted\. /)]]);
  expect(state().emails.map((email) => email.subject)).toEqual(['them own a', 'them own b']);
});

it('only what the server confirms leaves the list, beside one that stays', async () => {
  showList(['a', 'b', 'c'].map((id) => message(id, ['trash'])));
  meanwhile = () => move('c', 'inbox');
  servers.me.instead = (method) => (method === 'Email/set' ? (full) => ({ ...full, destroyed: ['a'], notDestroyed: { b: { type: 'forbidden', description: 'Not allowed' } } }) : undefined);
  await deleteTicked();
  expect(notices()).toEqual([['error', '2 messages could not be deleted', expect.stringMatching(/^1 email deleted\. .*Not allowed/)]]);
  expect(state().emails.map((email) => [email.id, email.mailboxIds])).toEqual([['b', { trash: true }], ['c', { inbox: true }]]);
});

it.each<[string, () => void]>([
  ['another folder', () => { state().selectMailbox('inbox'); useEmailStore.setState({ emails: [message('x', ['inbox'])] }); }],
  ['another login, which has the same ids,', () => {
    useAuthStore.setState({ client: clients.them, activeAccountId: 'them' });
    useEmailStore.setState({ mailboxes: listed('own'), selectedMailbox: 'trash', emails: ['a', 'b'].map((id) => message(id, ['trash'], { login: 'them' })) });
  }],
])('asks the server after the plugin, about the messages of the question, with %s on screen by then', async (what, change) => {
  showList(['a', 'b'].map((id) => message(id, ['trash'])));
  emailHooks.onBeforeEmailDelete.register('slow', (async () => { change(); move('b', 'inbox'); return true; }) as never);
  await deleteTicked();
  expect([destroyed(), servers.them.calls.filter(([method]) => method.startsWith('Email/'))]).toEqual([['a'], []]);
  // The list on screen by then is as it was.
  expect(state().emails.map((email) => [email.subject, Object.keys(email.mailboxIds).length])).toEqual(what === 'another folder' ? [['me own x', 1]] : [['them own a', 1], ['them own b', 1]]);
  expect(state().emails.every((email) => email.mailboxIds[state().selectedMailbox])).toBe(true);
});

it('Shift+Delete destroys them wherever they are, and asks the server for nothing', async () => {
  const members = asConversation(['a', 'b'].map((id) => message(id, ['trash'])));
  move('b', 'inbox');
  await deleteRow(members, true);
  expect(servers.me.requests[0]).toBe('Email/set');
  expect(destroyed()).toEqual(['a', 'b']);
  expect(notices()).toEqual([['success', '1 conversation deleted', undefined]]);
});

it('reads the list and the folders again through the login on screen when one stayed', async () => {
  showList([message('a', ['trash'], { stamped: true }), message('a', ['trash'], { login: 'them', stamped: true })], { isUnifiedView: true, unifiedRole: 'trash', selectedMailbox: '__unified_trash__' });
  move('a', 'inbox', 'them');
  await deleteTicked();
  expect(vi.mocked(state().refreshCurrentMailbox).mock.calls).toEqual([[clients.me]]);
  expect(vi.mocked(state().fetchMailboxes).mock.calls).toEqual([[clients.me]]);
  expect(vi.mocked(state().fetchAccountMailboxes).mock.calls).toEqual([[clients.them, 'them']]);
});
