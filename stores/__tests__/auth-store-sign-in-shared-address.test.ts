import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// Which entry a sign-in goes to when several logins send from one address: the server names a
// session by its login, and a provider's sign-in goes by the first address (or the one that looks
// like the login, which none does here).

interface Login { mailbox: string; addresses: string[]; mailboxName?: string }
const server = vi.hoisted(() => ({ logins: {} as Record<string, Login>, namesOwner: true }));

vi.mock('@/lib/jmap/client', async () => {
  const { JMAPClient } = await import('./helpers/login-client');
  /** The token is the login's name. With a password, the login the typed name opens. */
  class Client extends JMAPClient {
    login = '';
    static withBearer(serverUrl: string, token: string, username: string) {
      const client = new this(serverUrl, username);
      client.login = token;
      return client;
    }
    async connect() {
      this.login ||= Object.keys(server.logins).find((name) => name === this.username || server.logins[name].addresses.includes(this.username)) ?? '';
      if (!server.logins[this.login]) throw new Error('Authentication failed: 401');
    }
    getTypedUsername() { return this.username; }
    getUsername() { return this.username || (server.logins[this.login].mailboxName ?? this.login); }
    getSessionUsername() { return this.login; }
    getAccountId() { return server.logins[this.login].mailbox; }
    async getIdentities() { return server.logins[this.login].addresses.map((email, i) => ({ id: `i${i}`, email, name: email, mayDelete: false })); }
    getSessionSnapshot() {
      const id = this.getAccountId();
      return { primaryAccounts: { 'urn:ietf:params:jmap:mail': id }, accounts: { [id]: { name: this.login, isPersonal: true, accountCapabilities: server.namesOwner ? { 'urn:ietf:params:jmap:principals:owner': { accountIdForPrincipal: id, principalId: id } } : {} } } };
    }
  }
  return { JMAPClient: Client };
});
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));

/** The accounts whose store was moved out of the way (lib/offline/__tests__/store-owner.test.ts has what happens then). */
const moved = vi.hoisted(() => [] as string[]);
vi.mock('@/lib/offline/offline-mode', async (original) => ({
  ...(await original<object>()),
  moveOutOfTheWay: async (...[account, , note]: [string, unknown, () => void]) => { moved.push(account); note(); },
  whenSettled: async () => {},
}));

import * as nav from '@/lib/browser-navigation';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';
import { clients } from '@/stores/auth/connected-clients';
import { OFFLINE_ACCOUNTS_KEY } from '@/lib/offline/state';

const SERVER = 'https://mail.x.test';
const TEAM = 'team@x.test';
const ANNA = 'anna@x.test';
const idOf = (name: string) => `${name}@mail.x.test`;

const waiting = (username: string, over: Partial<AccountEntry> = {}): AccountEntry => ({
  id: idOf(username), label: username, serverUrl: SERVER, username, authMode: 'oauth', cookieSlot: 3, rememberMe: true,
  displayName: username, email: username, avatarColor: '#000', lastLoginAt: 1, isConnected: false, hasError: false, isDefault: false, awaitingSignIn: true,
  mailboxOwner: 'm-anna', sessionName: 'asmith', serverIdentifiers: [idOf('asmith'), idOf(username)], ...over,
});
/** What an entry from before any of it was recorded has. */
const NOTHING = { mailboxOwner: undefined, sessionName: undefined, serverIdentifiers: undefined };
const list = (...accounts: AccountEntry[]) => useAccountStore.setState({ accounts, activeAccountId: null, defaultAccountId: null });
const ids = () => useAccountStore.getState().accounts.map(({ id }) => id);
const entryOf = (name: string) => useAccountStore.getState().getAccountById(idOf(name));
const active = () => useAuthStore.getState().activeAccountId;

let token = '';
/** Every sign-in without a typed name. */
const WITH_PROVIDER: Array<[string, () => Promise<unknown>]> = [
  ['a provider', () => useAuthStore.getState().loginWithOAuth(SERVER, 'code', 'verifier', `${SERVER}/callback`)],
  ['server-side SSO', () => useAuthStore.getState().loginWithServerSso('code', 'state')],
  ['the desktop app\'s hand-off', () => useAuthStore.getState().loginWithDesktopHandoff('code', 'verifier', { remember: true, rememberPassword: false } as never)],
  ['the web app\'s hand-off', () => useAuthStore.getState().loginWithWebAppHandoff('state', 'code', 'verifier')],
];
const asked = (signIn: () => Promise<unknown>) => (target?: string) => {
  if (target) sessionStorage.setItem('oauth_reauthenticate_account', target);
  else sessionStorage.removeItem('oauth_reauthenticate_account');
  return signIn();
};
const PROVIDERS = WITH_PROVIDER.map(([how, signIn]) => [how, asked(signIn)] as const);
const WAYS = [...PROVIDERS, ['an access token', (target?: string) => useAuthStore.getState().loginWithToken(SERVER, token, true, target)] as const];

/** Ben signs in, whose mailbox isn't Anna's. */
const signInBen = (addresses = [TEAM, 'ben@x.test'], login = 'bsmith') => { server.logins[login] = { mailbox: 'm-ben', addresses }; token = login; };

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  clients.clear();
  moved.length = 0;
  server.logins = { asmith: { mailbox: 'm-anna', addresses: [TEAM, ANNA] } };
  server.namesOwner = true;
  token = 'asmith';
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null, error: null });
  vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useEmailStore.setState({ prefetchInitialData: async () => {} } as never);
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const tokens = { access_token: token, expires_in: 3600, remember: true, server_url: SERVER };
    if (url.includes('/api/config')) return Response.json(createConfig());
    if (url === '/api/auth/verify') return Response.json({ result: 'ok' });
    if (url.includes('/api/auth/desktop-handoff/redeem')) return Response.json({ flow: 'tokens', ...tokens });
    if (url.includes('/api/auth/handoff/web-app') || url === '/api/auth/sso/complete' || (url.startsWith('/api/auth/token') && init?.method === 'POST')) return Response.json(tokens);
    return Response.json({});
  }));
});

describe.each(WAYS)('a sign-in asked for an entry, with %s', (_how, signIn) => {
  const refused = async (row: AccountEntry) => {
    list(row);
    await signIn(row.id);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAccountStore.getState().accounts).toEqual([row]);
  };

  it('doesn\'t go by the last session name when the server names another owner', async () => {
    signInBen(['ben@x.test'], 'info');
    await refused(waiting(ANNA, { sessionName: 'info', serverIdentifiers: [idOf('info')] }));
  });

  it.each([
    ['the server names none', false, { mailboxOwner: undefined }],
    ['the server names none and nothing was recorded', false, NOTHING],
    ['none was recorded', true, { mailboxOwner: undefined }],
    ['it is another one', true, {}],
  ])('doesn\'t go by an address in common, as to the owner: %s', async (_case, namesOwner, over) => {
    server.namesOwner = namesOwner;
    signInBen();
    await refused(waiting(TEAM, over));
    await refused(waiting(ANNA, { email: TEAM, ...over, ...('serverIdentifiers' in over && over.serverIdentifiers === undefined ? {} : { serverIdentifiers: [idOf('asmith'), idOf(TEAM)] }) }));
  });

  it('doesn\'t go by an address in common that is the login\'s own name', async () => {
    server.namesOwner = false;
    signInBen(['ben@x.test'], TEAM);
    await refused(waiting(ANNA, { email: TEAM, mailboxOwner: undefined, serverIdentifiers: [idOf('asmith'), idOf(TEAM)] }));
  });

  it('sets aside what an entry with nothing recorded kept, until its store says whose it is', async () => {
    const row = waiting(TEAM, NOTHING);
    list(row);
    localStorage.setItem(OFFLINE_ACCOUNTS_KEY, JSON.stringify([row.id]));
    signInBen();
    await signIn(row.id);
    expect(active()).toBe(row.id);
    expect(moved).toEqual([row.id]);
  });

  it.each([
    ['its owner', true, { sessionName: undefined, serverIdentifiers: [idOf('asmith')] }],
    ['its session name', false, { mailboxOwner: undefined }],
    ['the session name among its identifiers', false, { mailboxOwner: undefined, sessionName: undefined }],
    ['its address, with nothing recorded', true, NOTHING],
  ])('goes to it by %s', async (_case, namesOwner, over) => {
    server.namesOwner = namesOwner;
    list(waiting(TEAM, over));
    await signIn(idOf(TEAM));
    expect(active()).toBe(idOf(TEAM));
    expect(ids()).toEqual([idOf(TEAM)]);
  });
});

describe.each(PROVIDERS)('a sign-in that asks for no entry, with %s', (_how, signIn) => {
  it.each([[true], [false]])('gets an entry of its own when its first address is another\'s (owner named: %s)', async (namesOwner) => {
    server.namesOwner = namesOwner;
    const row = waiting(TEAM, namesOwner ? {} : { mailboxOwner: undefined });
    list(row);
    signInBen();
    // Again, it goes to the same one.
    for (let time = 0; time < 2; time += 1) {
      await signIn();
      expect(active()).toBe(idOf('bsmith'));
      expect(ids()).toEqual([idOf(TEAM), idOf('bsmith')]);
      expect(entryOf(TEAM)).toEqual({ ...row, isDefault: entryOf(TEAM)!.isDefault });
    }

    // Also once the address is free.
    useAccountStore.getState().removeAccount(idOf(TEAM));
    await signIn();
    expect(ids()).toEqual([idOf('bsmith')]);
  });

  it('gets one of its own when only the name of a mailbox is in common', async () => {
    list(waiting(TEAM));
    signInBen([]);
    server.logins.bsmith.mailboxName = TEAM;
    await signIn();
    expect(ids()).toEqual([idOf(TEAM), idOf('bsmith')]);
  });

  it('goes on with the entry under its first address when that is its own', async () => {
    list(waiting(TEAM));
    await signIn();
    expect(active()).toBe(idOf(TEAM));
    expect(ids()).toEqual([idOf(TEAM)]);
  });

  it('is named by its first address while nobody else is', async () => {
    list();
    await signIn();
    expect(ids()).toEqual([idOf(TEAM)]);
  });
});

it('a password typed under the entry\'s name opens it with nothing recorded, though the server calls the session something else', async () => {
  server.namesOwner = false;
  server.logins = { asmith: { mailbox: 'm-anna', addresses: [ANNA] } };
  list(waiting(ANNA, { authMode: 'basic', ...NOTHING }));
  expect(await useAuthStore.getState().login(SERVER, ANNA, 'pw', undefined, true, idOf(ANNA))).toBe(true);
  expect(ids()).toEqual([idOf(ANNA)]);
});
