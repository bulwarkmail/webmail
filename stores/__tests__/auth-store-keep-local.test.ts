import 'fake-indexeddb/auto';
import { signedInAs } from '@/lib/offline/__tests__/helpers/store-owner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// What an automatic sign-out does to the mail on this device: it waits for the
// next sign-in, like an evicted account's (lib/offline/device-wipe.ts), and the
// account stays listed for that sign-in.

const purge = vi.hoisted(() => ({ files: 0 }));
vi.mock('@/lib/store/client/purge', () => ({ purgeStoreFiles: async () => { purge.files += 1; }, deleteStorePool: async () => {} }));
vi.mock('@/lib/compose-flush-registry', () => ({ flushComposers: vi.fn(async () => ({ total: 0, settled: 0, failed: 0, timedOut: false })) }));

import { useAuthStore } from '../auth-store';
import { useAccountStore } from '../account-store';
import * as state from '@/lib/offline/state';
import * as offline from '@/lib/offline/offline-mode';
import * as queue from '@/lib/offline/queue';
import * as lost from '@/lib/offline/lost';
import * as browserNavigation from '@/lib/browser-navigation';
import { InProcessStore } from '@/lib/store/__tests__/helpers/in-process-store';
import { setStoreBackend } from '@/lib/store/client/api';
import { clients as connectedClients, refusedAtConnect } from '@/stores/auth/connected-clients';

let store: InProcessStore;
const stops: Array<() => void> = [];
/** Offline mode runs once per page: each test's run stops after it. */
const start = () => { stops.push(offline.startOfflineMode()); };
afterEach(() => { for (const stop of stops.splice(0)) stop(); });

const ALICE = 'alice@mail.example.test';

function entry(id: string, cookieSlot: number) {
  return {
    id, label: id, serverUrl: 'https://mail.example.test', username: id.split('@mail')[0], authMode: 'oauth', rememberMe: true,
    displayName: id, email: id, lastLoginAt: Date.now(), isConnected: true, hasError: false, isDefault: cookieSlot === 0, cookieSlot, avatarColor: '#000',
  };
}

function answer(status: number, body: unknown = {}): Response {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function tokenAnswers(next: () => Response): void {
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    if (String(input).includes('/api/config')) return answer(200, createConfig());
    return String(input).includes('/api/auth/token') && init?.method !== 'DELETE' ? next() : answer(200);
  }));
}

/** `times`: as often as the retry timer would run it. */
async function refresh(times = 1): Promise<void> {
  for (let i = 0; i < times; i += 1) await useAuthStore.getState().refreshAccessToken({ accountId: ALICE });
  await vi.waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(false));
}

beforeEach(async () => {
  purge.files = 0;
  localStorage.clear();
  sessionStorage.clear();
  connectedClients.clear();
  refusedAtConnect.clear();
  vi.spyOn(browserNavigation, 'replaceWindowLocation').mockImplementation(() => {});
  store = new InProcessStore();
  setStoreBackend(store);
  useAccountStore.setState({ accounts: [entry(ALICE, 0)], activeAccountId: ALICE, defaultAccountId: ALICE } as never);
  useAuthStore.setState({ isAuthenticated: true, activeAccountId: ALICE, authMode: 'oauth', serverUrl: 'https://mail.example.test', username: 'alice' });
  state.writeEnabled([ALICE]);
  await queue.queueSend(ALICE, { subject: 'Unsent', to: [] }, { kind: 'email', args: [] });
});

function expectKept(): void {
  expect(purge.files).toBe(0);
  expect(state.useOfflineStore.getState().enabled).toEqual([ALICE]);
  expect(localStorage.getItem(state.OFFLINE_ACCOUNTS_KEY)).toContain(ALICE);
  expect(state.isEvicted(ALICE)).toBe(true);
  expect(store.removed).toEqual([]);
  expect(store.stopped).toBe(0);
  // Nothing was lost, so nothing is named at the sign-in page.
  expect(lost.consumeLost()).toEqual([]);
}

describe('an automatic sign-out of the active account', () => {
  it('keeps the data through a run of 502s from a proxy', async () => {
    tokenAnswers(() => answer(502, '<html>Bad Gateway</html>'));
    await refresh(5);
    expectKept();
  });

  it('keeps the data on a refusal that says nothing about the login', async () => {
    tokenAnswers(() => answer(401, { error: 'Refresh failed' }));
    await refresh();
    expectKept();
  });

  it('keeps the data on a refusal it can\'t read', async () => {
    tokenAnswers(() => answer(401, 'nope'));
    await refresh();
    expectKept();
  });

  it('keeps the data on a real invalid_grant: a password changed elsewhere gets it back with the new one', async () => {
    tokenAnswers(() => answer(401, { error: 'invalid_grant' }));
    start();
    await refresh();
    await vi.waitFor(() => expect(useAccountStore.getState().getAccountById(ALICE)?.awaitingSignIn).toBe(true));
    expectKept();
  });

  it('keeps the data at the organisation\'s session limit: that says nothing about the password', async () => {
    const { SESSION_TOO_OLD } = await import('@/lib/session-policy/constants');
    tokenAnswers(() => answer(401, { error: SESSION_TOO_OLD, maxHours: 8 }));
    start();
    await refresh();
    await vi.waitFor(() => expect(useAccountStore.getState().getAccountById(ALICE)?.awaitingSignIn).toBe(true));
    expectKept();
  });

  it('knows afterwards whose data waits, so someone new under the address gets none of it', async () => {
    const BOB = 'bob@mail.example.test';
    await state.checkStoreOwner(ALICE, signedInAs('a'), 'https://mail.example.test');
    // Signed in here once, with nothing kept.
    await state.checkStoreOwner(BOB, signedInAs('b'), 'https://mail.example.test');
    tokenAnswers(() => answer(401, { error: 'invalid_grant' }));
    start();
    await refresh();
    await vi.waitFor(() => expect(useAccountStore.getState().getAccountById(ALICE)?.awaitingSignIn).toBe(true));
    expect(Object.keys(state.readStoreOwners())).toEqual([ALICE]);
    await state.checkStoreOwner(ALICE, signedInAs('someone-new'), 'https://mail.example.test');
    expect(state.useOfflineStore.getState().enabled).toEqual([]);
    expect((await queue.readQueue(ALICE)).outbox).toEqual([]);
  });

  it('keeps what was set aside when everyone signs out', async () => {
    await state.checkStoreOwner(ALICE, signedInAs('a'), 'https://mail.example.test');
    state.markEvicted(ALICE);
    await state.checkStoreOwner(ALICE, signedInAs('someone-new'), 'https://mail.example.test');
    start();
    await useAuthStore.getState().logout();
    expect(purge.files).toBe(0);
    expect(Object.keys(state.readSetAside())).toHaveLength(1);
  });
});

describe('a background account', () => {
  const BOB = 'bob@mail.example.test';
  const token = async () => useAuthStore.getState().refreshAccessToken({ accountId: BOB });

  beforeEach(() => {
    useAccountStore.setState({ accounts: [entry(ALICE, 0), entry(BOB, 1)] } as never);
    state.writeEnabled([ALICE, BOB]);
    start();
  });

  it('keeps its data on an unknown refusal', async () => {
    tokenAnswers(() => answer(401, { error: 'Refresh failed' }));
    await token();
    await vi.waitFor(() => expect(useAccountStore.getState().getAccountById(BOB)?.awaitingSignIn).toBe(true));
    expect(state.isEvicted(BOB)).toBe(true);
    expect(store.removed).toEqual([]);
  });

  it('keeps its data on a real invalid_grant too', async () => {
    tokenAnswers(() => answer(401, { error: 'invalid_grant' }));
    await token();
    await vi.waitFor(() => expect(useAccountStore.getState().getAccountById(BOB)?.awaitingSignIn).toBe(true));
    expect(state.isEvicted(BOB)).toBe(true);
    expect(store.removed).toEqual([]);
  });

  it('keeps its mail and outbox through repeated server failures', async () => {
    tokenAnswers(() => answer(502, '<html>Bad Gateway</html>'));
    for (let attempt = 0; attempt < 5; attempt += 1) await token();
    expect(useAccountStore.getState().getAccountById(BOB)?.awaitingSignIn).toBe(true);
    expect(state.isEvicted(BOB)).toBe(true);
    expect(store.removed).toEqual([]);
    expect(state.useOfflineStore.getState().enabled).toEqual([ALICE, BOB]);
  });
});

describe('a sign-out of one account beside another', () => {
  it.each([['with mail kept', [ALICE]], ['with nothing kept', []]])('takes the note of whose store it was along, %s, and leaves the other\'s', async (_name, enabled) => {
    const BOB = 'bob@mail.example.test';
    state.writeEnabled(enabled);
    useAccountStore.setState({ accounts: [entry(ALICE, 0), entry(BOB, 1)] } as never);
    await state.checkStoreOwner(ALICE, signedInAs('a'), 'https://mail.example.test');
    await state.checkStoreOwner(BOB, signedInAs('b'), 'https://mail.example.test');
    start();
    useAccountStore.getState().removeAccount(ALICE);
    await vi.waitFor(() => expect(Object.keys(state.readStoreOwners())).toEqual([BOB]));
  });
});

describe('data waiting for a sign-in', () => {
  const BOB = 'bob@mail.example.test';

  beforeEach(async () => {
    state.writeEnabled([ALICE, BOB]);
    await queue.queueSend(BOB, { subject: 'Bob\'s', to: [] }, { kind: 'email', args: [] });
    useAccountStore.setState({ accounts: [entry(ALICE, 0), entry(BOB, 1)] } as never);
    useAccountStore.getState().removeAccount(BOB, 'evicted');
  });

  it('is hidden from anyone else, in every list', async () => {
    await offline.refreshQueueState();
    expect(state.useOfflineStore.getState().outbox.map((row) => row.subject)).toEqual(['Unsent']);
    expect((await queue.readQueue()).outbox.map((row) => row.account)).toEqual([ALICE]);
    await offline.refreshUsage();
    expect(state.visibleAccounts()).toEqual([ALICE]);
  });

  it('shows again when the account signs in', async () => {
    useAccountStore.getState().addAccount({ username: 'bob', serverUrl: 'https://mail.example.test', authMode: 'oauth', rememberMe: true, label: 'bob', displayName: 'bob', email: 'bob', lastLoginAt: 1, isConnected: true, hasError: false, isDefault: false } as never);
    expect(state.isEvicted(BOB)).toBe(false);
    await offline.refreshQueueState();
    expect(state.useOfflineStore.getState().outbox.map((row) => row.subject).sort()).toEqual(['Bob\'s', 'Unsent']);
  });

  it('goes after 30 days', async () => {
    localStorage.setItem(state.OFFLINE_EVICTED_KEY, JSON.stringify({ [BOB]: Date.now() - state.EVICTED_KEEP_MS - 1000 }));
    start();
    await vi.waitFor(() => expect(store.removed).toEqual([BOB]));
    expect(state.isEvicted(BOB)).toBe(false);
    expect(state.useOfflineStore.getState().enabled).toEqual([ALICE]);
  });

  it('stays before that', async () => {
    start();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.removed).toEqual([]);
    expect(state.useOfflineStore.getState().enabled).toEqual([ALICE, BOB]);
  });

  it('survives someone else\'s full sign-out, whose own data goes', async () => {
    start();
    await useAuthStore.getState().logout({ endProviderSession: false });
    await vi.waitFor(() => expect(store.removed).toEqual([ALICE]));
    expect(purge.files).toBe(0);
    expect(state.useOfflineStore.getState().enabled).toEqual([BOB]);
    expect(state.isEvicted(BOB)).toBe(true);
  });
});

describe('a sign-out that has to drop another account', () => {
  const BOB = 'bob@mail.example.test';

  it('keeps that account\'s data for its next sign-in, since nobody asked it', async () => {
    useAccountStore.setState({ accounts: [entry(ALICE, 0), { ...entry(BOB, 1), hasError: true }] } as never);
    state.writeEnabled([ALICE, BOB]);
    await queue.queueSend(BOB, { subject: 'Bob\'s', to: [] }, { kind: 'email', args: [] });
    start();
    tokenAnswers(() => answer(200));
    await useAuthStore.getState().logout({ endProviderSession: false });
    await vi.waitFor(() => expect(useAccountStore.getState().accounts.map((account) => account.id)).toEqual([BOB]));
    expect(useAccountStore.getState().getAccountById(BOB)?.awaitingSignIn).toBe(true);
    await vi.waitFor(() => expect(store.removed).toEqual([ALICE]));
    expect(purge.files).toBe(0);
    expect(state.isEvicted(BOB)).toBe(true);
    expect(state.useOfflineStore.getState().enabled).toEqual([BOB]);
    expect(lost.consumeLost()).not.toContain('Bob\'s');
  });
});

describe('a login without "remember me"', () => {
  it('ends with its data at a reload, naming lost mail, even before the host runs', async () => {
    useAccountStore.setState({ accounts: [{ ...entry(ALICE, 0), rememberMe: false }] } as never);
    tokenAnswers(() => answer(200));
    await useAuthStore.getState().checkAuth();
    expect(useAccountStore.getState().getAccountById(ALICE)).toBeUndefined();
    expect(state.isEvicted(ALICE)).toBe(false);
    start();
    await vi.waitFor(() => expect(purge.files).toBeGreaterThan(0));
    expect(lost.consumeLost()).toEqual(['Unsent']);
  });

  it('keeps its data when the reload was the app lock\'s: it has to sign in again, and loses nothing', async () => {
    localStorage.setItem('bulwark-app-lock', JSON.stringify({ on: true, locked: false }));
    useAccountStore.setState({ accounts: [{ ...entry(ALICE, 0), rememberMe: false }] } as never);
    tokenAnswers(() => answer(200));
    await useAuthStore.getState().checkAuth();
    expect(useAccountStore.getState().getAccountById(ALICE)).toBeUndefined();
    expect(state.isEvicted(ALICE)).toBe(true);
    start();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(purge.files).toBe(0);
    expect(lost.consumeLost()).toEqual([]);
  });
});
