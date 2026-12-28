import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// "Sign in again" for an account under another name than the one it has here:
// it may have been renamed on the mail server, or be somebody else's. Whose
// mailbox a name opens is up to the simulated server below.

/** The mailbox behind each name; none for a name the server doesn't take. */
const server = vi.hoisted(() => ({ mailbox: {} as Record<string, string>, namesOwner: true, identities: {} as Record<string, string> }));

vi.mock('@/lib/jmap/client', async () => {
  const { TokenLoginClient } = await import('./helpers/login-client');
  class Client extends TokenLoginClient {
    async connect() { if (!server.mailbox[this.username]) throw new Error('Authentication failed: 401'); }
    getAccountId() { return server.mailbox[this.username]; }
    async getIdentities() {
      const email = server.identities[this.username] ?? this.username;
      return [{ id: 'i', email, name: email, mayDelete: false }];
    }
    getSessionSnapshot() {
      const id = this.getAccountId();
      return { primaryAccounts: { 'urn:ietf:params:jmap:mail': id }, accounts: { [id]: { isPersonal: true, accountCapabilities: server.namesOwner ? { 'urn:ietf:params:jmap:principals:owner': { accountIdForPrincipal: id, principalId: id } } : {} } } };
    }
  }
  return { JMAPClient: Client };
});
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));

import * as nav from '@/lib/browser-navigation';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';
import { clients } from '@/stores/auth/connected-clients';
import { requireAccountSignIn } from '@/stores/auth/account-eviction';
import { waitForCredentialCleanup } from '@/stores/auth/slot-credentials';
import { syncedAccountId } from '@/stores/settings-sync';
import { useSettingsStore } from '@/stores/settings-store';
import { getAccountSlotHeadersFor } from '@/lib/auth/active-account-slot';
import { getMaxAccounts } from '@/lib/account-utils';

const SERVER = 'https://mail.x.test';
const OLD = 'alice@x.test';
const NEW = 'alice.new@x.test';
const BOB = 'bob@x.test';
const ALICE = `${OLD}@mail.x.test`;
const ALICE_SLOT = 3;
let requests: Array<{ call: string; body: Record<string, unknown> }>;

const entry = (username: string, cookieSlot: number, over: Partial<AccountEntry> = {}): AccountEntry => ({
  id: `${username}@mail.x.test`, label: username, serverUrl: SERVER, username, authMode: 'basic', cookieSlot, rememberMe: true,
  displayName: username, email: username, avatarColor: '#000', lastLoginAt: 1, isConnected: false, hasError: false, isDefault: false,
  serverIdentifiers: [`${username}@mail.x.test`], ...over,
});
const waiting = (over: Partial<AccountEntry> = {}) => entry(OLD, ALICE_SLOT, { mailboxOwner: 'm-alice', awaitingSignIn: true, ...over });
const list = (...accounts: AccountEntry[]) => useAccountStore.setState({ accounts, activeAccountId: null, defaultAccountId: null });
const alice = () => useAccountStore.getState().getAccountById(ALICE);
const login = (username: string, targetId?: string, totp?: string) => useAuthStore.getState().login(SERVER, username, username, totp, true, targetId);
const error = () => useAuthStore.getState().error;
/** Everything that was sent about a slot's cookies. */
const slotsWritten = () => requests.filter(({ call }) => !call.startsWith('POST /api/auth/verify')).map(({ call, body }) => `${call} ${body.slot ?? ''}`.trim());

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  clients.clear();
  requests = [];
  server.mailbox = { [NEW]: 'm-alice', [BOB]: 'm-bob' };
  server.namesOwner = true;
  server.identities = {};
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null, error: null });
  vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  useEmailStore.setState({ prefetchInitialData: async () => {} } as never);
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
    if (url.includes('/api/config')) return json(createConfig());
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    requests.push({ call: `${init?.method ?? 'GET'} ${url}`, body });
    if (url === '/api/auth/verify') return json({ result: server.mailbox[String(body.username ?? body.token)] ? 'ok' : 'unauthorized' });
    if (url === '/api/auth/totp-token-exchange') return server.mailbox[String(body.username)] ? json({ access_token: body.username, expires_in: 3600 }) : json({ error: 'invalid_credentials' }, 401);
    if (url === '/api/auth/token?slot=3' && init?.method === 'POST') return json({ access_token: NEW, expires_in: 3600 });
    return json({});
  }));
});

describe('the same mailbox under a new name', () => {
  it('keeps the entry, its id and what goes by it', async () => {
    list(waiting({ label: 'Work' }));
    expect(await login(NEW, ALICE)).toBe(true);

    expect(useAccountStore.getState().accounts).toHaveLength(1);
    expect(alice()).toMatchObject({ username: NEW, email: NEW, displayName: NEW, label: 'Work', mailboxOwner: 'm-alice' });
    expect(alice()?.awaitingSignIn).toBeFalsy();
    expect(useAuthStore.getState()).toMatchObject({ activeAccountId: ALICE, username: NEW });
    useSettingsStore.getState().enableSync(NEW, SERVER);
    expect(syncedAccountId()).toBe(ALICE);
    expect(getAccountSlotHeadersFor(NEW, SERVER)).toEqual({ 'X-JMAP-Cookie-Slot': String(alice()!.cookieSlot) });
    useSettingsStore.getState().disableSync();
  });

  it('is found by a later sign-in with the new name from the plain form, and signs in again as often as needed', async () => {
    list(waiting());
    await login(NEW, ALICE);
    expect(await login(NEW)).toBe(true);
    expect(useAccountStore.getState().accounts.map(({ id }) => id)).toEqual([ALICE]);

    await requireAccountSignIn(ALICE, null);
    expect(await login(NEW, ALICE)).toBe(true);
    expect(useAccountStore.getState().accounts.map(({ id, username }) => [id, username])).toEqual([[ALICE, NEW]]);
  });

  it('is kept with a two-step code too', async () => {
    list(waiting());
    expect(await login(NEW, ALICE, '123456')).toBe(true);
    expect(alice()).toMatchObject({ username: NEW, authMode: 'oauth' });
    expect(requests.find(({ call }) => call.endsWith('totp-token-exchange'))?.body.slot).toBe(alice()!.cookieSlot);
  });

  it('is kept when a provider or an access token signs it in', async () => {
    list(waiting({ authMode: 'oauth' }));
    sessionStorage.setItem('oauth_reauthenticate_account', ALICE);
    expect(await useAuthStore.getState().loginWithOAuth(SERVER, 'code', 'verifier', `${SERVER}/callback`)).toBe(true);
    expect(alice()).toMatchObject({ username: NEW, cookieSlot: ALICE_SLOT });
    // The server's context has to name the token's own account.
    expect(requests.find(({ call }) => call === 'POST /api/auth/stalwart-context')?.body.username).toBe(NEW);

    list(waiting({ authMode: 'token' }));
    expect(await useAuthStore.getState().loginWithToken(SERVER, NEW, true, ALICE)).toBe(true);
    expect(alice()).toMatchObject({ username: NEW });
  });
});

describe('a sign-in that is not certain to be the same account', () => {
  it.each([
    ['is another mailbox', {}, BOB, undefined],
    ['is another mailbox, with a two-step code', {}, BOB, '123456'],
    ['is on a server that names no owner', { namesOwner: false }, NEW, undefined],
    ['has only an address in common, on a server that names no owner', { namesOwner: false, identities: { [BOB]: OLD } }, BOB, undefined],
  ])('leaves the entry as it was and says so when it %s', async (_case, kind, name, totp) => {
    Object.assign(server, kind);
    list(waiting());
    const before = alice();

    expect(await login(name, ALICE, totp)).toBe(false);
    await waitForCredentialCleanup(0);

    expect(error()).toBe('other_account');
    expect(useAccountStore.getState().accounts).toEqual([before]);
    expect(slotsWritten().filter((call) => call.includes(`slot=${ALICE_SLOT}`) || call.endsWith(` ${ALICE_SLOT}`))).toEqual([]);
    // Tokens a code got are gone again.
    expect(slotsWritten().includes('DELETE /api/auth/token?slot=0')).toBe(!!totp);

    // The way out: the same without the entry.
    expect(await login(name, undefined, totp)).toBe(true);
    expect(useAccountStore.getState().accounts.map(({ id }) => id)).toEqual([ALICE, `${name}@mail.x.test`]);
    expect(alice()).toMatchObject({ username: OLD, awaitingSignIn: true, cookieSlot: ALICE_SLOT });
  });

  it('says so for an entry whose owner was never recorded', async () => {
    list(waiting({ mailboxOwner: undefined }));
    expect(await login(NEW, ALICE)).toBe(false);
    expect(error()).toBe('other_account');
    expect(alice()).toMatchObject({ username: OLD, awaitingSignIn: true });
  });

  it('leaves another listed account of that name alone', async () => {
    const bob = entry(BOB, 1, { mailboxOwner: 'm-bob', awaitingSignIn: true });
    list(waiting(), bob);
    expect(await login(BOB, ALICE)).toBe(false);
    expect(error()).toBe('other_account');
    expect(useAccountStore.getState().accounts).toEqual([waiting(), bob]);
  });

  it('reads as a wrong password when the server refused it', async () => {
    list(waiting());
    expect(await login('nobody@x.test', ALICE)).toBe(false);
    expect(error()).toBe('invalid_credentials');
    expect(alice()).toEqual(waiting());
  });

  it('says that the list is full when it cannot become a new account', async () => {
    list(waiting({ mailboxOwner: undefined }), ...Array.from({ length: getMaxAccounts() - 1 }, (_, i) => entry(`u${i}@x.test`, 10 + i)));
    expect(await login(NEW)).toBe(false);
    expect(error()).toBe('account_limit');
  });
});

describe('the old name, once somebody else has it', () => {
  beforeEach(async () => {
    list(waiting());
    await login(NEW, ALICE);
    server.mailbox[OLD] = 'm-somebody';
    requests = [];
  });

  it.each([
    ['with a password', () => login(OLD)],
    ['with a two-step code', () => login(OLD, undefined, '123456')],
    ['with an access token', () => useAuthStore.getState().loginWithToken(SERVER, OLD, true)],
  ])('does not open the renamed account %s', async (_how, signIn) => {
    const before = alice();
    const client = clients.get(ALICE);

    expect(await signIn()).toBe(false);

    expect(error()).toBe('name_in_use');
    expect(useAccountStore.getState().accounts).toEqual([before]);
    expect(clients.get(ALICE)).toBe(client);
    expect(slotsWritten().filter((call) => call.endsWith(` ${before!.cookieSlot}`) || call.includes(`slot=${before!.cookieSlot}`))).toEqual([]);
  });

  it('nor when that account waits for a sign-in', async () => {
    await requireAccountSignIn(ALICE, null);
    const before = alice();
    expect(await login(OLD, ALICE)).toBe(false);
    expect(error()).toBe('name_in_use');
    expect(alice()).toEqual(before);
  });

  it('opens it again when the name still leads to the same mailbox', async () => {
    server.mailbox[OLD] = 'm-alice';
    expect(await login(OLD)).toBe(true);
    expect(useAccountStore.getState().accounts.map(({ id, username }) => [id, username])).toEqual([[ALICE, OLD]]);
  });
});
