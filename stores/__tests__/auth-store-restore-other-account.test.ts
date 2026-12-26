import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// A slot that holds another account's sign-in on the same mail server must not
// open that account's mail under the name of the one the slot is listed for.

vi.mock('@/lib/jmap/client', () => import('./helpers/login-client'));
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));

import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { clients } from '@/stores/auth/connected-clients';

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
