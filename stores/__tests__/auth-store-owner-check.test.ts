import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// Every way to an account goes through the check of what is kept under its id, before its
// client is used for anything.

const check = vi.hoisted(() => ({ refuses: '', asked: [] as Array<[string, boolean]> }));
vi.mock('@/lib/offline/state', async (original) => {
  const real = await original<typeof import('@/lib/offline/state')>();
  return {
    ...real,
    checkStoreOwner: async (...asked: Parameters<typeof real.checkStoreOwner>) => {
      check.asked.push([asked[0], asked[3]?.kept ?? false]);
      if (asked[0] === check.refuses) throw new Error(real.STORE_NOT_CLEARED);
      return real.checkStoreOwner(...asked);
    },
  };
});
vi.mock('@/lib/jmap/client', async () => ({ JMAPClient: (await import('./helpers/login-client')).JMAPClient }));
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));

import { JMAPClient } from '@/lib/jmap/client';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { clients } from '@/stores/auth/connected-clients';
import { activateSession } from '@/stores/auth/session-activation';
import { connectSlotClient } from '@/stores/auth/slot-restore';
import { getMaxAccounts } from '@/lib/account-utils';

const SERVER = 'https://mail.x.test';
const entry = (name: string, cookieSlot: number) => ({
  id: `${name}@x.test@mail.x.test`, label: name, serverUrl: SERVER, username: `${name}@x.test`, authMode: 'basic' as const,
  rememberMe: true, cookieSlot, displayName: name, email: `${name}@x.test`, isConnected: false, hasError: false,
  lastLoginAt: 1, avatarColor: '#000000', isDefault: cookieSlot === 0,
});
const alice = entry('alice', 0);
const bob = entry('bob', 1);
const holds = [alice.username, bob.username];
const listed = (id: string) => useAccountStore.getState().getAccountById(id);

beforeAll(() => {
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/config')) return new Response(JSON.stringify(createConfig()), { status: 200 });
    if (url.includes('/api/auth/session') && init?.method === 'PUT') {
      return new Response(JSON.stringify({ serverUrl: SERVER, username: holds[Number(/slot=(\d+)/.exec(url)?.[1] ?? 0)], password: 'x' }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  }));
});

beforeEach(() => {
  check.refuses = '';
  check.asked = [];
  clients.clear();
  useAccountStore.setState({ accounts: [alice, bob], activeAccountId: alice.id, defaultAccountId: alice.id });
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: alice.id, error: null });
});

it('a start leaves an account out that does not pass, and asks for a sign-in', async () => {
  check.refuses = alice.id;
  await useAuthStore.getState().checkAuth();
  expect(clients.has(alice.id)).toBe(false);
  expect(listed(alice.id)).toMatchObject({ awaitingSignIn: true });
  expect(useAuthStore.getState().activeAccountId).toBe(bob.id);
});

it('a switch to an account already connected goes back when it does not pass', async () => {
  for (const account of [alice, bob]) clients.set(account.id, new JMAPClient(SERVER, account.username, 'x'));
  useAuthStore.setState({ isAuthenticated: true, client: clients.get(alice.id) as never });
  check.refuses = bob.id;
  await useAuthStore.getState().switchAccount(bob.id);
  expect(useAuthStore.getState().activeAccountId).toBe(alice.id);
  expect(clients.has(bob.id)).toBe(false);
  expect(listed(bob.id)).toMatchObject({ awaitingSignIn: true });
});

it('a sign-in that does not pass says why and leaves the account on screen alone', async () => {
  useAccountStore.setState({ accounts: [alice, { ...bob, awaitingSignIn: true }] });
  const shown = new JMAPClient(SERVER, alice.username, 'x');
  clients.set(alice.id, shown);
  useAuthStore.setState({ isAuthenticated: true, client: shown as never });
  check.refuses = bob.id;
  expect(await useAuthStore.getState().login(SERVER, bob.username, 'x', undefined, false, bob.id)).toBe(false);
  expect(useAuthStore.getState()).toMatchObject({ error: 'store_not_cleared', activeAccountId: alice.id, client: shown });
  expect(clients.has(bob.id)).toBe(false);
  expect(listed(bob.id)).toMatchObject({ awaitingSignIn: true });
});

it('a refused sign-in names a full browser storage as such', async () => {
  const { classifyLoginError, signInFailureKey } = await import('@/stores/auth/login-errors');
  const { STORAGE_FULL, STORE_NOT_CLEARED } = await import('@/lib/offline/state');
  for (const key of [classifyLoginError, signInFailureKey]) {
    expect([STORAGE_FULL, STORE_NOT_CLEARED].map((message) => key(new Error(message)))).toEqual(['browser_storage_full', 'store_not_cleared']);
  }
});

it('a new sign-in of an account that is signed in, when it does not pass, leaves none for the next start', async () => {
  for (const account of [alice, bob]) clients.set(account.id, new JMAPClient(SERVER, account.username, 'x'));
  useAuthStore.setState({ isAuthenticated: true, client: clients.get(alice.id) as never });
  check.refuses = alice.id;
  expect(await useAuthStore.getState().login(SERVER, alice.username, 'x')).toBe(false);
  expect(useAuthStore.getState()).toMatchObject({ error: 'store_not_cleared', isAuthenticated: false, client: null });
  expect(clients.has(alice.id)).toBe(false);
  expect(listed(alice.id)).toMatchObject({ awaitingSignIn: true });
  expect(listed(bob.id)?.awaitingSignIn).toBeFalsy();
});

it('a sign-in past the account limit changes nothing that is kept here', async () => {
  const others = Array.from({ length: getMaxAccounts() }, (_, slot) => entry(`other${slot}`, slot));
  useAccountStore.setState({ accounts: others });
  // Its account is known only once the provider has answered: no check before that.
  await expect(activateSession(useAuthStore.setState as never, useAuthStore.getState, {
    client: new JMAPClient(SERVER, bob.username, 'x'), serverUrl: SERVER, username: bob.username, accountId: bob.id, cookieSlot: 1, authMode: 'oauth',
  } as never)).rejects.toThrow('Maximum');
  expect(check.asked).toEqual([]);
});

it('a sign-in taken over from another window counts as a new one, a start as a kept one', async () => {
  const set = useAuthStore.setState as never;
  const credential = { session: { serverUrl: SERVER, username: bob.username, password: 'x' } } as never;
  await connectSlotClient(set, useAuthStore.getState, bob, credential);
  await connectSlotClient(set, useAuthStore.getState, bob, credential, { newSignIn: true });
  expect(check.asked).toEqual([[bob.id, true], [bob.id, false]]);
});
