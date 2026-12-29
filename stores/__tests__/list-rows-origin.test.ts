import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installFakeServer, PRIMARY, SERVER, SHARED, type FakeServer } from '@/lib/jmap/__tests__/fake-jmap-server';
import { JMAPClient } from '@/lib/jmap/client';
import type { Email } from '@/lib/jmap/types';
import { restoreAccount, snapshotAccount } from '@/lib/account-state-manager';
import { buildMailPath } from '@/lib/deep-links';
import { forgetFolderLists } from '@/lib/folder-list-cache';
import { originOf } from '@/lib/mail-origin';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { messageRef } from '@/stores/email/routing';
import { bootEmailSnapshot } from '@/stores/email/snapshot';
import { createTabEmailStore } from '@/stores/email/tab-store';

// Whatever way a list came on screen, each of its rows says where it was read
// (lib/jmap/core/origin.ts): what is done to a message goes by it.

const LOGIN = 'me@example.test';
const INBOX = 'mb-inbox';
const TEAM_INBOX = `${SHARED}:mb-inbox`;
let server: FakeServer;
let client: JMAPClient;
const store = () => useEmailStore.getState();
const accounts = () => store().emails.map((email) => originOf(email)?.account);

/** Every list has the same two messages, however often it is asked for. */
const answerQueries = () => {
  const answer = server.fetch.getMockImplementation() as (input: unknown, init?: RequestInit) => Promise<Response>;
  server.fetch.mockImplementation(async (input: unknown, init?: RequestInit) => {
    const response = await answer(input, init);
    if (!init?.body || !response.headers.get('Content-Type')?.startsWith('application/json')) return response;
    const body = await response.json() as { methodResponses?: Array<[string, Record<string, unknown>, string]> };
    for (const [name, result] of body.methodResponses ?? []) {
      if (name === 'Email/query') Object.assign(result, { ids: ['q1', 'q2'], total: 2 });
      const list = result.list as Array<{ id: string }> | undefined;
      // "The ones the query found".
      if (name === 'Email/get' && list?.[0]?.id === 'r1') result.list = ['q1', 'q2'].map((id) => ({ ...list[0], id, threadId: `t-${id}` }));
    }
    return new Response(JSON.stringify(body), { status: response.status, headers: { 'Content-Type': 'application/json' } });
  });
};
const signIn = async () => {
  client = new JMAPClient(SERVER, 'me@example.test', 'x');
  await client.connect();
  useAuthStore.setState({
    client, activeAccountId: LOGIN, serverUrl: SERVER, isAuthenticated: true,
    getClientForAccount: ((id: string) => (id === LOGIN ? client : undefined)) as never,
    getAllConnectedClients: (() => new Map([[LOGIN, client]])) as never,
  });
};
const open = async (folder: string) => {
  store().selectMailbox(folder);
  await store().fetchEmails(client, folder);
};
/** The page is loaded again on `folder`: its list is put back before the login has a client. */
const reload = (folder: string) => {
  const { mailboxes, selectedMailbox, emails, totalEmails, hasMoreEmails, listOrder, emailListSync } = store();
  // An emptied store drops what is saved.
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  localStorage.setItem('auth-storage', JSON.stringify({ state: { isAuthenticated: true, activeAccountId: LOGIN, serverUrl: SERVER } }));
  localStorage.setItem('email-snapshot', JSON.stringify({ v: 4, account: LOGIN, mailboxes, selectedMailbox, emails, totalEmails, hasMoreEmails, listOrder, emailListSync }));
  window.history.replaceState(null, '', `/en${buildMailPath({ mailboxId: folder, emailId: null, threadId: null }, mailboxes)}`);
  bootEmailSnapshot(useEmailStore);
};

beforeEach(async () => {
  localStorage.clear();
  forgetFolderLists();
  clearAllHooks();
  server = installFakeServer();
  answerQueries();
  await signIn();
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  await store().fetchMailboxes(client);
});
afterEach(() => {
  window.history.replaceState(null, '', '/');
  clearAllHooks();
  vi.unstubAllGlobals();
  useEmailStore.setState(useEmailStore.getInitialState(), true);
});

describe.each([['first', INBOX, PRIMARY], ['second', TEAM_INBOX, SHARED]])('every row says where it was read: the %s inbox', (_name, folder, account) => {
  const other = folder === INBOX ? TEAM_INBOX : INBOX;

  it('read from the server, and read again', async () => {
    await open(folder);
    expect(accounts()).toEqual([account, account]);
    await store().refreshCurrentMailbox(client);
    expect(accounts()).toEqual([account, account]);
  });

  it('put back by a reload, at once and when nothing has changed since', async () => {
    await open(folder);
    reload(folder);
    const saved = store().emails;
    expect(accounts()).toEqual([account, account]);
    await store().fetchEmails(client, undefined, { background: true });
    // The rows stay the ones put back.
    expect(store().emails[0]).toBe(saved[0]);
    expect(accounts()).toEqual([account, account]);
    await open(other);
    await open(folder);
    expect(accounts()).toEqual([account, account]);
  });

  it('of a login that is opened again', async () => {
    await open(folder);
    snapshotAccount(LOGIN);
    useEmailStore.setState({ emails: [] });
    restoreAccount(LOGIN, client);
    expect(accounts()).toEqual([account, account]);
  });

  it('handed back by a plugin, with a row of its own', async () => {
    emailHooks.onEmailsFetched.register('p', ((emails: Email[]) => [{ ...structuredClone(emails[0]), id: 'made' }, ...structuredClone(emails)]) as never);
    await open(folder);
    expect(store().emails.map((email) => email.id)).toEqual(['made', 'q1', 'q2']);
    expect(accounts()).toEqual([account, account, account]);
  });

  it('and is acted on by that before the first load after a reload is through', async () => {
    await open(folder);
    reload(folder);
    const held = store().emails[0];
    void store().fetchEmails(client, undefined, { background: true });
    store().selectMailbox(other);
    server.requests.length = 0;
    await store().toggleStar(client, held.id, ...messageRef(useEmailStore.getState, held));
    const written = server.requests.flatMap(({ calls }) => calls).filter(([name]) => name === 'Email/set');
    expect(written.map(([, args]) => args.accountId)).toEqual([account]);
  });
});

describe('a saved list', () => {
  /** What is written for a message before the first load is through. */
  const starred = async (held: Email) => {
    server.requests.length = 0;
    const done = await store().toggleStar(client, held.id, ...messageRef(useEmailStore.getState, held)).then(() => true, () => false);
    return { done, written: server.requests.flatMap(({ calls }) => calls).filter(([name]) => name === 'Email/set').length };
  };

  it('from before the login moved to another server is left alone and replaced', async () => {
    await open(INBOX);
    // As kept from before the login's account moved.
    useEmailStore.setState((state) => ({ mailboxes: state.mailboxes.map((folder) => (folder.isShared ? folder : { ...folder, accountId: 'Z' })) }));
    reload(INBOX);
    const [held] = store().emails;
    expect(accounts()).toEqual(['Z', 'Z']);
    const loaded = store().fetchEmails(client, undefined, { background: true });
    expect(await starred(held)).toEqual({ done: false, written: 0 });
    await loaded;
    expect(accounts()).toEqual([PRIMARY, PRIMARY]);
    expect(store().emails[0]).not.toBe(held);
  });

  it('from before that goes when the load fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await open(INBOX);
    useEmailStore.setState((state) => ({ mailboxes: state.mailboxes.map((folder) => (folder.isShared ? folder : { ...folder, accountId: 'Z' })) }));
    reload(INBOX);
    server.mode = 'error';
    await store().fetchEmails(client, undefined, { background: true });
    expect(store().emails).toEqual([]);
  });

  it('that couldn\'t be told by what was kept is told by the client, also a row read since', async () => {
    await open(INBOX);
    useEmailStore.setState((state) => ({ mailboxes: state.mailboxes.map((folder) => (folder.isShared ? folder : { ...folder, accountId: undefined })) }));
    reload(INBOX);
    expect(accounts()).toEqual([undefined, undefined]);
    const [first, second] = store().emails;
    const other = { ...second, id: 'other' };
    useEmailStore.setState({ emails: [{ ...first, keywords: { $flagged: true } }, second, other], selectedEmail: { ...second } });
    void store().fetchEmails(client, undefined, { background: true });
    expect(accounts()).toEqual([PRIMARY, PRIMARY, undefined]);
    expect(originOf(store().selectedEmail)?.account).toBe(PRIMARY);
  });

  it('is told also when a tab of its own loads first', async () => {
    await open(INBOX);
    useEmailStore.setState((state) => ({ mailboxes: state.mailboxes.map((folder) => (folder.isShared ? folder : { ...folder, accountId: undefined })) }));
    reload(INBOX);
    useEmailStore.setState((state) => ({ emails: state.emails.map((email) => ({ ...email })) }));
    const tab = createTabEmailStore(useEmailStore, { login: LOGIN, mailboxId: TEAM_INBOX });
    await tab.store.getState().fetchEmails(client, TEAM_INBOX);
    expect(accounts()).toEqual([PRIMARY, PRIMARY]);
  });
});

it('a saved list whose folder is gone is not put back', async () => {
  await open(INBOX);
  useEmailStore.setState({ mailboxes: store().mailboxes.filter((folder) => folder.role !== 'inbox') });
  reload(INBOX);
  expect(store().emails).toEqual([]);
});
