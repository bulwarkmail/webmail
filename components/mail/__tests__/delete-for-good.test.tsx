import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { JMAPClient } from '@/lib/jmap/client';
import { setOfflineHooks } from '@/lib/jmap/offline-hooks';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { mailOrigin, markOrigin } from '@/lib/mail-origin';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useToastStore } from '@/stores/toast-store';

// "Delete forever?" is about a message where it was when the user was asked. Right before
// it is destroyed the server says where it is now: still there it goes, else it stays.

const viewer = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));
vi.mock('@/components/email/email-viewer', () => ({ EmailViewer: (props: Record<string, unknown>) => { viewer.props = props; return null; } }));
vi.mock('@/components/error', () => ({
  ErrorBoundary: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
  EmailViewerErrorFallback: () => null,
}));
/** The questions asked, and what happens before the yes. */
const question = vi.hoisted(() => ({ titles: [] as string[], meanwhile: () => {} }));
const answer = vi.hoisted(() => async (options: { title?: string } | (() => { title?: string })) => {
  question.titles.push((typeof options === 'function' ? options() : options).title ?? '');
  question.meanwhile();
  return true;
});
vi.mock('@/components/email/mail-ask', async (importOriginal) => ({
  ...await importOriginal<object>(), ...(await import('../../pro/__tests__/helpers/mail-ask')).mailAskAnswering(answer),
}));
const page = vi.hoisted(() => ({ isWindow: false }));
vi.mock('@/lib/popout/window-role', async (importOriginal) => ({ ...await importOriginal<object>(), isPopoutWindow: () => page.isWindow }));
vi.mock('@/lib/popout/moved-undo', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/popout/moved-undo')>();
  // No main window takes the notice over here.
  return { ...real, offerMoveUndo: (...[kind, client, restore, t, , options]: Parameters<typeof real.offerMoveUndo>) => real.offerMoveUndo(kind, client, restore, t, false, options) };
});

const { ProEmailView } = await import('@/components/pro/pro-email-view');
const { useEmailActions } = await import('../use-email-actions');

type Folders = Record<string, string | null>;
interface Server { url: string; listed: string[]; folders: Record<string, Folders>; mail: Record<string, string[]>; requests: string[]; sets: Array<Record<string, unknown>>; reads: 'ok' | 'down' | 'refused' | 'silent' | 'folderless' | 'gone' }
const FOLDERS: Folders = { inbox: 'inbox', trash: 'trash', junk: 'junk', below: null };
const newServer = (url: string): Server => ({
  url, listed: [], folders: { own: { ...FOLDERS }, second: { ...FOLDERS } }, mail: { own: ['trash'], second: ['trash'] }, requests: [], sets: [], reads: 'ok',
});
let server: Server;
let other: Server;

const body = { bodyValues: { 1: { value: 'Hi' } }, textBody: [{ partId: '1', type: 'text/plain' }], htmlBody: [{ partId: '1', type: 'text/plain' }] };
const asSet = (ids: string[]) => Object.fromEntries(ids.map((id) => [id, true]));
const onServer = (mailboxIds: Record<string, boolean>): Email => ({
  id: 'm1', threadId: 't1', subject: 'Plans', receivedAt: '2026-12-01T10:00:00Z', keywords: { $seen: true }, mailboxIds,
  from: [{ email: 'sam@example.org' }], to: [{ email: 'me@example.org' }], attachments: [], size: 10, ...body,
}) as unknown as Email;

const answerOf = (at: Server, method: string, args: Record<string, unknown>): Record<string, unknown> => {
  const account = args.accountId as string;
  if (method === 'Mailbox/get') {
    const has = Object.entries(at.folders[account]).map(([id, role]) => ({ id, name: id, role }));
    if (at.reads === 'folderless') return { accountId: account, list: [], notFound: [] };
    // As with more folders than a server gives at once: not all of them come without their ids.
    if (!args.ids) return { accountId: account, list: has.slice(0, 1), notFound: [] };
    const ids = args.ids as string[];
    return { accountId: account, list: has.filter(({ id }) => ids.includes(id)), notFound: ids.filter((id) => !(id in at.folders[account])) };
  }
  if (method === 'Email/get') {
    if (at.reads === 'gone') return { accountId: account, list: [], notFound: args.ids };
    if (at.reads === 'silent') return { accountId: account, list: [], notFound: [] };
    // Without ids: those the query before it found, for a list.
    const rows = args.ids ? undefined : at.listed.map((id) => ({ ...onServer({ trash: true }), id, threadId: `t-${id}`, subject: at.url }));
    return { accountId: account, list: rows ?? (args.ids as string[]).map((id) => ({ ...onServer(asSet(at.mail[account])), id })), notFound: [] };
  }
  if (method === 'Email/query') return { accountId: account, ids: at.listed, total: at.listed.length, position: 0, queryState: 'q', canCalculateChanges: false };
  if (method === 'Email/set') {
    at.sets.push(args);
    const update = args.update as Record<string, { mailboxIds?: Record<string, boolean> }> | undefined;
    if (update?.m1?.mailboxIds) at.mail[account] = Object.keys(update.m1.mailboxIds);
    return { accountId: account, destroyed: args.destroy, updated: update && Object.fromEntries(Object.keys(update).map((id) => [id, null])) };
  }
  return { accountId: account, list: [] };
};
const clientOf = (at: Server) => Object.assign(JMAPClient.withBearer(at.url, 'x', 'me@example.org'), { accountId: 'own', apiUrl: `${at.url}/jmap` });

const id = (folder: string, account: string) => (account === 'own' ? folder : `${account}:${folder}`);
const listed = (account: string) => Object.entries(FOLDERS).map(([name, role]) => ({
  id: id(name, account), originalId: name, name, role: role ?? undefined, accountId: account, isShared: account !== 'own',
  totalEmails: 1, unreadEmails: 0, totalThreads: 1, unreadThreads: 0, isSubscribed: true, ...(name === 'below' ? { parentId: id('trash', account) } : {}),
}) as unknown as Mailbox);
/** The message as the page read it, when it was in `folders`. */
const copy = (account: string, ...folders: string[]) =>
  markOrigin(onServer(asSet(folders.map((name) => id(name, account)))), mailOrigin(server.url, 'own', account));

let client: JMAPClient;
const state = () => useEmailStore.getState();
const toasts = () => useToastStore.getState().toasts.map((toast) => [toast.title, !!toast.action]);
const errors = () => useToastStore.getState().toasts.filter((toast) => toast.type === 'error').map((toast) => toast.title.replace('notifications.', ''));
const DESTROYED = (account: string) => [{ accountId: account, destroy: ['m1'] }];
const TRASHED = (account: string) => [{ accountId: account, update: { m1: { mailboxIds: { trash: true } } } }];
const FOREVER = expect.stringContaining('delete_forever_title');
const MOVED = [['pwaWindows.message_moved', false]];

/** The message open in one of the places that delete a single one. `del` is drawn first, then run. */
interface Place { del: (forGood?: boolean) => () => Promise<unknown>; folders: () => string[]; hasLeft: () => boolean }
const actions = (showFolders: (email: Email, mailboxIds: Record<string, boolean>) => void) => renderHook(() => useEmailActions({
  client, selectedEmail: state().selectedEmail, emails: state().emails, viewMailboxes: state().mailboxes,
  selectedMailbox: state().selectedMailbox, isUnifiedView: false, disableThreading: false, isMobile: false,
  cursorOnly: false, paneConversationView: false, fullscreenReading: false, mailLayout: 'focus', interfaceLayout: 'classic' as never,
  conversationThread: null, closePhoneConversation: () => {}, ask: { confirm: answer, place: (_at: string, row: React.ReactNode) => row, askingAt: null } as never,
  moveUnavailableHint: () => undefined, backToList: () => useEmailStore.setState({ selectedEmail: null }), openEmail: async () => {}, showFolders,
})).result.current;
const idsOf = (email: Email | null | undefined) => Object.keys(email?.mailboxIds ?? {});

const places: Array<[string, (account: string, ...folders: string[]) => Promise<Place>]> = [
  ['the reader', async (account, ...folders) => {
    useEmailStore.setState({ emails: [], selectedEmail: copy(account, ...folders) });
    return {
      del: (forGood) => { const now = actions(() => {}); return () => now.handleDelete(state().selectedEmail, forGood); },
      folders: () => idsOf(state().selectedEmail), hasLeft: () => !state().selectedEmail,
    };
  }],
  ['a message of a conversation', async (account, ...folders) => {
    let shown: Email | null = copy(account, ...folders);
    const source = { client, clientAccountId: 'me', accountId: account === 'own' ? undefined : account };
    return {
      del: () => {
        const now = actions((email, mailboxIds) => { shown = { ...email, mailboxIds }; });
        return () => now.handleDeleteConversationMessage(shown!, source, { leave: () => { shown = null; }, restore: () => { shown = copy(account, ...folders); } });
      },
      folders: () => idsOf(shown), hasLeft: () => !shown,
    };
  }],
  ...[['a tab', false], ['a window', true]].map(([name, isWindow]): [string, (account: string, ...folders: string[]) => Promise<Place>] => [name as string, async (account, ...folders) => {
    page.isWindow = isWindow as boolean;
    const where = server.mail[account];
    server.mail[account] = folders;
    viewer.props = null;
    const onClose = vi.fn();
    render(<ProEmailView emailId="m1" client={client} clientAccountId="me" accountId={account === 'own' ? undefined : account} onClose={onClose} noAutomaticActions />);
    await waitFor(() => expect(viewer.props?.email).toBeTruthy());
    server.mail[account] = where;
    server.requests = [];
    return {
      del: () => () => (viewer.props!.onDelete as () => Promise<void>)(),
      folders: () => idsOf(viewer.props!.email as Email), hasLeft: () => onClose.mock.calls.length > 0,
    };
  }]),
];

beforeEach(() => {
  server = newServer('https://one.example'); other = newServer('https://two.example');
  question.titles = []; question.meanwhile = () => {}; page.isWindow = false;
  clearAllHooks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const at = String(url).startsWith(server.url) ? server : other;
    const calls = (JSON.parse(String(init.body)) as { methodCalls: [string, Record<string, unknown>, string][] }).methodCalls;
    at.requests.push(calls.map(([method]) => method).join(' '));
    if (at.reads === 'down') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify({ sessionState: 's', methodResponses: calls.map(([method, args, tag]) => (
      at.reads === 'refused' && method.endsWith('/get') ? ['error', { type: 'serverFail' }, tag] : [method, answerOf(at, method, args), tag]
    )) }), { status: 200 });
  }));
  client = clientOf(server);
  useToastStore.setState({ toasts: [] });
  useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false, confirmDelete: false, disableThreading: false } as never);
  const theirs = clientOf(other);
  useAuthStore.setState({
    client, activeAccountId: 'me', isAuthenticated: true,
    getClientForAccount: ((login: string) => ({ me: client, them: theirs }[login])) as never,
    getAllConnectedClients: (() => new Map([['me', client], ['them', theirs]])) as never,
  });
  useEmailStore.setState({
    ...useEmailStore.getInitialState(), mailboxes: [...listed('own'), ...listed('second')], accountMailboxes: { them: listed('own') },
    searchFilters: { ...DEFAULT_SEARCH_FILTERS }, fetchMailboxes: vi.fn().mockResolvedValue(undefined), fetchAccountMailboxes: vi.fn().mockResolvedValue(undefined),
    refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined),
  } as never, true);
});
afterEach(() => { cleanup(); setOfflineHooks(null); clearAllHooks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const run = (del: () => Promise<unknown>) => act(async () => { await del(); });

describe.each(places)('deleting for good from %s', (_name, open) => {
  describe.each(['own', 'second'])('(%s)', (account) => {
    const show = (...folders: string[]) => { state().selectMailbox(id('trash', account)); return open(account, ...folders); };

    it('destroys it where it was asked about, right after the server said it is there', async () => {
      const it = await show('trash');
      await run(it.del());
      expect(question.titles).toEqual([FOREVER]);
      expect(server.sets).toEqual(DESTROYED(account));
      expect(server.requests.slice(-2)).toEqual(['Email/get Mailbox/get', 'Email/set']);
      expect(toasts()).toEqual([['notifications.email_deleted', false]]);
      expect(it.hasLeft()).toBe(true);
    });

    it.each([['at the question', false], ['by the yes', true]])('leaves it where it is when it is elsewhere %s, and the next Delete is the ordinary one', async (_when, isOpen) => {
      const it = await show('trash');
      const move = () => { server.mail[account] = ['inbox']; };
      if (isOpen) question.meanwhile = move; else move();
      await run(it.del());
      expect(question.titles).toEqual([FOREVER]);
      expect(server.sets).toEqual([]);
      expect(toasts()).toEqual(MOVED);
      expect([it.hasLeft(), it.folders()]).toEqual([false, [id('inbox', account)]]);

      question.titles = []; question.meanwhile = () => {};
      useToastStore.setState({ toasts: [] });
      await run(it.del());
      expect(question.titles).toEqual([]);
      expect(server.sets).toEqual(TRASHED(account));
      expect(toasts()).toEqual([[expect.stringMatching(/moved_to_trash|email_deleted|to_trash/), true]]);
    });
  });

  it.each([
    ['there is no connection', 'down'], ['the server refuses to say', 'refused'],
    ['the answer leaves the message out', 'silent'], ['the answer leaves its folder out', 'folderless'],
  ] as const)('destroys nothing and says so when %s', async (_why, reads) => {
    state().selectMailbox('trash');
    const it = await open('own', 'trash');
    question.meanwhile = () => { server.reads = reads; };
    await run(it.del());
    expect(server.sets).toEqual([]);
    expect(errors()).toEqual(['error_deleting']);
    expect([it.hasLeft(), it.folders()]).toEqual([false, ['trash']]);
  });

  it('is done with one that is gone already, without an error', async () => {
    state().selectMailbox('trash');
    const it = await open('own', 'trash');
    question.meanwhile = () => { server.reads = 'gone'; };
    await run(it.del());
    expect(server.sets).toEqual([]);
    expect(toasts()).toEqual([['notifications.email_deleted', false]]);
    expect(it.hasLeft()).toBe(true);
  });

  it.each([
    ['is no longer the Trash', () => { server.folders.own.trash = null; }], ['is gone', () => { delete server.folders.own.trash; }],
  ])('leaves it alone once its folder %s', async (_what, change) => {
    state().selectMailbox('trash');
    const it = await open('own', 'trash');
    question.meanwhile = change;
    await run(it.del());
    expect(server.sets).toEqual([]);
    expect(toasts()).toEqual(MOVED);
    // The folders are read again, for the next Delete, and the list.
    expect(state().fetchMailboxes).toHaveBeenCalled();
    expect(state().refreshCurrentMailbox).toHaveBeenCalled();
  });

  it('goes to the login it was asked in, whichever is active by the yes', async () => {
    state().selectMailbox('trash');
    const it = await open('own', 'trash');
    question.meanwhile = () => {
      useAuthStore.setState({ activeAccountId: 'them', client: useAuthStore.getState().getClientForAccount('them') });
      useEmailStore.setState({ mailboxes: listed('own'), selectedMailbox: 'inbox', emails: [], selectedEmail: null });
    };
    await run(it.del());
    expect(server.sets).toEqual(DESTROYED('own'));
    expect([other.requests, other.sets]).toEqual([[], []]);
  });

  it('asks nothing about "forever" and goes to the Trash, with Undo, when it is known to be elsewhere', async () => {
    server.mail.own = ['inbox'];
    state().selectMailbox('trash');
    const it = await open('own', 'inbox');
    await run(it.del());
    expect(question.titles).toEqual([]);
    expect(server.sets).toEqual(TRASHED('own'));
    expect(toasts()[0][1]).toBe(true);
  });

  it('moves one in a folder below the Trash to the Trash', async () => {
    server.mail.own = ['below'];
    state().selectMailbox('below');
    const it = await open('own', 'below');
    await run(it.del());
    expect(question.titles).toEqual([]);
    expect(server.sets).toEqual(TRASHED('own'));
  });

  it.each([
    ['"Delete permanently"', { deleteAction: 'permanent' }, 'inbox'], ['"Permanently delete spam"', { permanentlyDeleteJunk: true }, 'junk'],
  ])('with %s: destroys it where it was, and nowhere else', async (_setting, settings, folder) => {
    useSettingsStore.setState(settings as never);
    state().selectMailbox(folder);
    server.mail.own = ['below'];
    const it = await open('own', folder);
    await run(it.del());
    expect(server.sets).toEqual([]);
    expect(toasts()).toEqual(MOVED);
    server.mail.own = [folder];
    await run((await open('own', folder)).del());
    expect(server.sets).toEqual(DESTROYED('own'));
  });

  it('looks after a plugin was asked, not before', async () => {
    emailHooks.onBeforeEmailDelete.register('slow', (async () => { server.mail.own = ['inbox']; return true; }) as never);
    state().selectMailbox('trash');
    const it = await open('own', 'trash');
    await run(it.del());
    expect(server.sets).toEqual([]);
    expect(toasts()).toEqual(MOVED);
  });
});

it('Shift+Delete destroys it wherever it is, and asks the server for nothing', async () => {
  state().selectMailbox('trash');
  const it = await places[0][1]('own', 'trash');
  server.mail.own = ['inbox'];
  await run(it.del(true));
  expect(server.requests).toEqual(['Email/set']);
  expect(server.sets).toEqual(DESTROYED('own'));
});

it('goes by the folder in the question, not by one the page learns of before the yes', async () => {
  useSettingsStore.setState({ deleteAction: 'permanent' } as never);
  state().selectMailbox('inbox');
  const it = await places[0][1]('own', 'inbox');
  question.meanwhile = () => { server.mail.own = ['below']; useEmailStore.setState({ selectedEmail: copy('own', 'below') }); };
  await run(it.del());
  expect(server.sets).toEqual([]);
  expect(toasts()).toEqual(MOVED);
});

it('the copy on the device does not say where a message is', async () => {
  const local = vi.fn(async (_client: unknown, calls: Array<[string, Record<string, unknown>, string]>) => ({
    sessionState: 's', methodResponses: calls.map(([method, args, tag]) => [method, answerOf(server, method, args), tag]),
  }));
  setOfflineHooks({ skipNetwork: () => true, answer: local as never, record: () => {}, noteNetwork: () => {}, serverGone: async () => true, blob: async () => null, recordBlob: () => {}, holdUpload: async () => null });
  state().selectMailbox('trash');
  const it = await places[0][1]('own', 'trash');
  await run(it.del());
  expect([local.mock.calls.length, server.sets]).toEqual([0, []]);
  expect(errors()).toEqual(['error_deleting']);
});

it('the rows of the list and of an open conversation show where it is now, too', async () => {
  state().selectMailbox('trash');
  const row = copy('own', 'trash');
  useEmailStore.setState({ emails: [row], selectedEmail: row, threadEmailsCache: new Map([['t1', [row]]]) });
  server.mail.own = ['inbox'];
  const now = actions(() => {});
  await run(() => now.handleDelete(row));
  const { emails, selectedEmail, threadEmailsCache } = state();
  expect([emails[0], selectedEmail, threadEmailsCache.get('t1')![0]].map(idsOf)).toEqual([['inbox'], ['inbox'], ['inbox']]);
});

describe('the list on screen, once a message turned out to be elsewhere', () => {
  const asked = (at: Server) => at.requests.filter((methods) => methods.includes('Email/query')).length;
  const rows = () => state().emails.map((email) => [email.id, email.subject]);
  const settled = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
  beforeEach(() => {
    server.listed = ['a1', 'a2'];
    other.listed = ['b1'];
    useEmailStore.setState({
      refreshCurrentMailbox: useEmailStore.getInitialState().refreshCurrentMailbox, selectedMailbox: 'trash',
      emails: server.listed.map((id) => ({ ...copy('own', 'trash'), id, threadId: `t-${id}`, subject: server.url })),
    });
  });
  /** A tab or a window of the login that is not active. */
  const openTheirs = async () => {
    render(<ProEmailView emailId="m1" client={useAuthStore.getState().getClientForAccount('them')} clientAccountId="them" onClose={() => {}} noAutomaticActions />);
    await waitFor(() => expect(viewer.props?.email).toBeTruthy());
    other.mail.own = ['inbox'];
    await run(viewer.props!.onDelete as () => Promise<void>);
    await settled();
    expect(other.sets).toEqual([]);
    expect(toasts()).toEqual(MOVED);
  };
  beforeEach(() => { viewer.props = null; });

  it('is read again through its own login after a delete in a tab of the other one', async () => {
    await openTheirs();
    expect(rows()).toEqual([['a1', server.url], ['a2', server.url]]);
    expect([asked(server), asked(other)]).toEqual([1, 0]);
  });

  it('is not read in a window, which shows none', async () => {
    page.isWindow = true;
    useEmailStore.setState({ selectedMailbox: '', emails: [] });
    await openTheirs();
    expect(rows()).toEqual([]);
    expect([asked(server), asked(other)]).toEqual([0, 0]);
  });

  it('is the one of the login switched to while the server was asked', async () => {
    const it = await places[1][1]('own', 'trash');
    server.mail.own = ['inbox'];
    const theirs = useAuthStore.getState().getClientForAccount('them')!;
    const read = client.getEmailPlace.bind(client);
    client.getEmailPlace = async (...args) => {
      const place = await read(...args);
      useAuthStore.setState({ activeAccountId: 'them', client: theirs });
      useEmailStore.setState({ mailboxes: listed('own'), selectedMailbox: 'trash', emails: [], selectedEmail: null });
      return place;
    };
    await run(it.del());
    await settled();
    expect(server.sets).toEqual([]);
    expect(rows()).toEqual([['b1', other.url]]);
    expect(asked(server)).toBe(0);
  });
});
