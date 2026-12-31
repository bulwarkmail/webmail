import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// A slot that holds another account's sign-in on the same mail server must not
// open that account's mail under the name of the one the slot is listed for.

const server = vi.hoisted(() => ({ mailbox: {} as Record<string, string>, personal: true, namesOwner: true, pushKey: 'key-1' as string | undefined, aliases: [] as string[] }));

vi.mock('@/lib/jmap/client', async () => {
  const { JMAPClient } = await import('./helpers/login-client');
  class Client extends JMAPClient {
    getAccountId() { return server.mailbox[this.username] ?? super.getAccountId(); }
    async getIdentities() {
      return [...await super.getIdentities(), ...server.aliases.map((email) => ({ id: `id-${email}`, email, name: email, mayDelete: true }))];
    }
    getSessionSnapshot() {
      const id = this.getAccountId();
      const capabilities = server.pushKey ? { 'urn:ietf:params:jmap:webpush-vapid': { applicationServerKey: server.pushKey } } : {};
      return { capabilities, primaryAccounts: { 'urn:ietf:params:jmap:mail': id }, accounts: { [id]: { isPersonal: server.personal, accountCapabilities: server.namesOwner ? { 'urn:ietf:params:jmap:principals:owner': { accountIdForPrincipal: id, principalId: id } } : {} } } };
    }
  }
  return { JMAPClient: Client };
});
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));

import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { clients } from '@/stores/auth/connected-clients';
import { isRenamedAccount, trackSignInTarget, verifySignInTarget } from '@/stores/auth/session-ownership';
import { JMAPClient } from '@/lib/jmap/client';

const account = {
  id: 'alice@x.test@mail.x.test', label: 'Alice', serverUrl: 'https://mail.x.test', username: 'alice@x.test', authMode: 'basic' as const,
  rememberMe: true, cookieSlot: 0, displayName: 'Alice', email: 'alice@x.test', isConnected: false, hasError: false,
  lastLoginAt: 1, avatarColor: '#000000', isDefault: true,
};
const slots = vi.hoisted(() => ({ holds: [] as string[], at: undefined as number | undefined }));
const bob = {
  ...account, id: 'bob@x.test@mail.x.test', label: 'Bob', username: 'bob@x.test', displayName: 'Bob', email: 'bob@x.test',
  cookieSlot: 1, isDefault: false,
};
const requests: string[] = [];
const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
  const url = String(input);
  requests.push(`${init?.method ?? 'GET'} ${url}`);
  if (url.includes('/api/auth/session') && init?.method === 'PUT') {
    const username = slots.holds[Number(/slot=(\d+)/.exec(url)?.[1] ?? 0)];
    return new Response(JSON.stringify({ serverUrl: account.serverUrl, username, password: 'x', signedInAt: slots.at }), { status: 200 });
  }
  if (url.includes('/api/config')) return new Response(JSON.stringify(createConfig()), { status: 200 });
  return new Response('{}', { status: 200 });
});

beforeAll(() => {
  vi.stubGlobal('fetch', fetchMock);
});

beforeEach(() => {
  requests.length = 0;
  clients.clear();
  server.mailbox = {};
  server.personal = true;
  server.namesOwner = true;
  server.pushKey = 'key-1';
  server.aliases = [];
  slots.at = undefined;
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null, error: null });
});

async function start(accounts: AccountEntry[]) {
  useAccountStore.setState({ accounts, activeAccountId: account.id, defaultAccountId: account.id });
  useAuthStore.setState({ activeAccountId: account.id });
  await useAuthStore.getState().checkAuth();
}

const entry = (id: string) => useAccountStore.getState().getAccountById(id);

it.each([
  ['recorded names, no sign-in time', [account.id], undefined],
  ['recorded names, the same sign-in time', [account.id], 5000],
  ['no recorded names, but the other account is listed', undefined, 5000],
])('asks for a sign-in when the slot holds another account: %s', async (_case, serverIdentifiers, at) => {
  slots.holds = ['bob@x.test', 'bob@x.test'];
  slots.at = at;
  await start([{ ...account, signedInAt: at, serverIdentifiers }, bob]);

  expect(clients.has(account.id)).toBe(false);
  expect(entry(account.id)).toMatchObject({ isConnected: false, awaitingSignIn: true });
  // The app goes on with the account that is really signed in, under its own name.
  expect(useAuthStore.getState()).toMatchObject({ activeAccountId: bob.id, isAuthenticated: true });
  expect(useAuthStore.getState().client?.getUsername()).toBe('bob@x.test');
  await vi.waitFor(() => expect(requests).toContain('DELETE /api/auth/session?slot=0'));
  expect(requests).not.toContain('DELETE /api/auth/session?slot=1');
});

it('opens an account the server calls by a name recorded at its sign-in', async () => {
  slots.holds = ['alice.long@x.test'];
  slots.at = undefined;
  await start([{ ...account, serverIdentifiers: ['Alice.Long@x.test@mail.x.test'] }]);
  expect(useAuthStore.getState()).toMatchObject({ activeAccountId: account.id, isAuthenticated: true });
});

it('opens an account from before names were recorded, and records them', async () => {
  slots.holds = ['alice.long@x.test'];
  slots.at = undefined;
  await start([account]);
  expect(useAuthStore.getState()).toMatchObject({ activeAccountId: account.id, isAuthenticated: true });
  expect(entry(account.id)?.serverIdentifiers).toEqual(['alice.long@x.test@mail.x.test']);
});

// Renamed on the server, with no alias left: no name matches, the owner of the mailbox does.
const renamed = { ...account, serverIdentifiers: [account.id], mailboxOwner: 'm1' };

it('opens an account renamed on the server, and records its new name', async () => {
  slots.holds = ['alice.new@x.test'];
  server.mailbox = { 'alice.new@x.test': 'm1' };
  await start([renamed]);
  expect(useAuthStore.getState()).toMatchObject({ activeAccountId: account.id, isAuthenticated: true });
  expect(entry(account.id)).toMatchObject({ mailboxOwner: 'm1', serverIdentifiers: ['alice.new@x.test@mail.x.test'] });
});

it('records the mailbox owner of an account it knows by name', async () => {
  slots.holds = ['alice@x.test'];
  server.mailbox = { 'alice@x.test': 'm1' };
  await start([account]);
  expect(entry(account.id)?.mailboxOwner).toBe('m1');
});

it.each([
  ['the mailbox is another one', 'm2', {}, []],
  ['the mailbox is a shared one', 'm1', { personal: false }, []],
  ['the server names no owner and may repeat ids', 'm1', { namesOwner: false }, []],
  ['the session is another listed account by name', 'm1', {}, [bob]],
  ['another listed account has the same owner', 'm1', {}, [{ ...bob, id: 'carol@x.test@mail.x.test', awaitingSignIn: true, mailboxOwner: 'm1' }]],
])('does not take a session under another name for a renamed account when %s', async (_case, mailbox, kind, others) => {
  slots.holds = ['bob@x.test', 'bob@x.test'];
  server.mailbox = { 'bob@x.test': mailbox };
  Object.assign(server, kind);
  await start([renamed, ...others]);
  expect(clients.has(account.id)).toBe(false);
  expect(entry(account.id)).toMatchObject({ isConnected: false, awaitingSignIn: true });
});

it.each([
  ['has the same push key', 'key-1'],
  ['names no push key', undefined],
  ['has another push key', 'key-2'],
])('goes on with a renamed account when the server %s, and keeps the key it has now', async (_case, pushKey) => {
  slots.holds = ['alice.new@x.test'];
  server.mailbox = { 'alice.new@x.test': 'm1' };
  server.pushKey = pushKey;
  await start([{ ...renamed, serverPushKey: 'key-1' }]);
  expect(clients.has(account.id)).toBe(true);
  expect(entry(account.id)).toMatchObject({ isConnected: true, serverPushKey: pushKey ?? 'key-1', sessionName: 'alice.new@x.test' });
});

it('asks for a new sign-in under the same name when the owner is another one', async () => {
  const kept = { ...account, mailboxOwner: 'm1', serverPushKey: 'key-1' };
  slots.holds = ['alice@x.test'];
  server.mailbox = { 'alice@x.test': 'm2', 'bob@x.test': 'm3' };
  await start([kept]);
  expect(clients.has(account.id)).toBe(false);
  expect(entry(account.id)).toMatchObject({ mailboxOwner: 'm1', serverPushKey: 'key-1', awaitingSignIn: true });

  useAccountStore.setState({ accounts: [{ ...bob, cookieSlot: 0 }, { ...kept, cookieSlot: 1 }], activeAccountId: bob.id, defaultAccountId: bob.id });
  clients.set(account.id, new JMAPClient(account.serverUrl, 'alice@x.test', 'x'));
  useAuthStore.setState({ activeAccountId: bob.id, isAuthenticated: true });
  await useAuthStore.getState().switchAccount(account.id);
  expect(useAuthStore.getState().activeAccountId).toBe(bob.id);
  expect(clients.has(account.id)).toBe(false);
});

it('goes on with accounts from before owners and push keys were recorded, and records them', async () => {
  slots.holds = ['alice@x.test', 'bob@x.test'];
  server.mailbox = { 'alice@x.test': 'm1', 'bob@x.test': 'm2' };
  await start([account, { ...bob, awaitingSignIn: false, cookieSlot: 1 }]);
  await vi.waitFor(() => expect(entry(bob.id)?.isConnected).toBe(true));
  expect([account.id, bob.id].map((id) => entry(id))).toMatchObject([
    { isConnected: true, mailboxOwner: 'm1', serverPushKey: 'key-1' }, { isConnected: true, mailboxOwner: 'm2', serverPushKey: 'key-1' },
  ]);
});

it('knows an account renamed while it went on by its new name at the next sign-in', async () => {
  slots.holds = ['alice.new@x.test'];
  server.mailbox = { 'alice.new@x.test': 'm1' };
  await start([renamed]);
  useAccountStore.getState().updateAccount(account.id, { awaitingSignIn: true });
  const waiting = entry(account.id)!;
  trackSignInTarget(waiting);
  const client = new JMAPClient(account.serverUrl, 'alice.new@x.test', 'x');
  await expect(verifySignInTarget(useAuthStore.getState, client, waiting)).resolves.toBeUndefined();
});

describe('isRenamedAccount', () => {
  const client = (serverUrl: string) => new JMAPClient(serverUrl, 'alice.new@x.test', 'x');

  it('does not compare owners across servers', () => {
    server.mailbox = { 'alice.new@x.test': 'm1' };
    useAccountStore.setState({ accounts: [renamed] });
    expect(isRenamedAccount(client('https://mail.x.test/'), renamed, [])).toBe(true);
    expect(isRenamedAccount(client('https://mail.x.test:8443'), renamed, [])).toBe(false);
  });
});

it('lets a renamed account that waits for a sign-in in with its own mailbox and its earlier name only', async () => {
  const waiting = { ...renamed, awaitingSignIn: true };
  useAccountStore.setState({ accounts: [waiting] });
  trackSignInTarget(waiting);
  const signIn = (mailbox: string) => {
    server.mailbox = { 'alice.new@x.test': mailbox };
    return verifySignInTarget(useAuthStore.getState, new JMAPClient(account.serverUrl, 'alice.new@x.test', 'x'), waiting);
  };
  await expect(signIn('m1')).rejects.toThrow('OTHER_ACCOUNT');
  server.aliases = ['alice@x.test'];
  await expect(signIn('m1')).resolves.toBeUndefined();
  await expect(signIn('m2')).rejects.toThrow('OTHER_ACCOUNT');
});

it('switches to an account renamed while it sat connected', async () => {
  slots.holds = ['bob@x.test', 'alice.new@x.test'];
  server.mailbox = { 'alice.new@x.test': 'm1', 'bob@x.test': 'm2' };
  const alice = { ...renamed, cookieSlot: 1, isDefault: false };
  useAccountStore.setState({ accounts: [{ ...bob, cookieSlot: 0 }, alice], activeAccountId: bob.id, defaultAccountId: bob.id });
  clients.set(alice.id, new JMAPClient(account.serverUrl, 'alice.new@x.test', 'x'));
  useAuthStore.setState({ activeAccountId: bob.id, isAuthenticated: true });
  await useAuthStore.getState().switchAccount(alice.id);
  expect(useAuthStore.getState()).toMatchObject({ activeAccountId: alice.id, error: null });
  expect(entry(alice.id)?.serverPushKey).toBe('key-1');
});

it('switches to a renamed account at a server with another push key, and keeps that', async () => {
  server.mailbox = { 'alice.new@x.test': 'm1', 'bob@x.test': 'm2' };
  server.pushKey = 'key-2';
  const alice = { ...renamed, cookieSlot: 1, isDefault: false, serverPushKey: 'key-1' };
  useAccountStore.setState({ accounts: [{ ...bob, cookieSlot: 0 }, alice], activeAccountId: bob.id, defaultAccountId: bob.id });
  clients.set(alice.id, new JMAPClient(account.serverUrl, 'alice.new@x.test', 'x'));
  useAuthStore.setState({ activeAccountId: bob.id, isAuthenticated: true });
  await useAuthStore.getState().switchAccount(alice.id);
  expect(useAuthStore.getState().activeAccountId).toBe(alice.id);
  expect(entry(alice.id)?.serverPushKey).toBe('key-2');
});
