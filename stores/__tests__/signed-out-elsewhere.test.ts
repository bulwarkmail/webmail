import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const replaceWindowLocation = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (original) => ({ ...(await original<typeof import('@/lib/browser-navigation')>()), replaceWindowLocation }));
vi.mock('@/stores/toast-store', () => ({ toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() }, useToastStore: { getState: () => ({}) } }));

import { apiFetch } from '@/lib/browser-navigation';
import { registerComposeFlush } from '@/lib/compose-flush-registry';
import { clients } from '../auth/connected-clients';
import { useAccountStore } from '../account-store';
import { useAuthStore } from '../auth-store';

// Two windows of one browser. The other one signs an account out.

const SERVER = 'https://mail.example.org';
const [ALICE, BOB] = ['alice', 'bob'].map((name) => `${name}@example.org@mail.example.org`);
const entry = (id: string, cookieSlot: number) => ({
  id, cookieSlot, username: id.replace(/@mail\.example\.org$/, ''), email: '', serverUrl: SERVER, authMode: 'basic', rememberMe: true, isConnected: true, signedInAt: cookieSlot + Date.now(),
});
const record = (...ids: string[]) => JSON.stringify(ids.map((id) => ({ id, cookieSlot: id === BOB ? 1 : 0 })));
const disconnect = vi.fn();
const fetched = vi.fn();
let switchAccount: ReturnType<typeof vi.fn>;
const stops: Array<() => void> = [];

function signedOutElsewhere(after: string) {
  const before = localStorage.getItem('account-sign-ins');
  localStorage.setItem('account-sign-ins', after);
  window.dispatchEvent(new StorageEvent('storage', { key: 'account-sign-ins', oldValue: before, newValue: after }));
}
const settle = () => vi.advanceTimersByTimeAsync(5000);
const listed = () => useAccountStore.getState().accounts.map((account) => account.id);

describe('an account another window signed out', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    localStorage.clear();
    fetched.mockImplementation(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetched);
    useAccountStore.setState({ accounts: [entry(ALICE, 0), entry(BOB, 1)] as never, activeAccountId: ALICE });
    localStorage.setItem('account-sign-ins', record(ALICE, BOB));
    for (const id of [ALICE, BOB]) clients.set(id, { disconnect } as never);
    switchAccount = vi.fn(async (id: string) => useAuthStore.setState({ activeAccountId: id }));
    useAuthStore.setState({ isAuthenticated: true, activeAccountId: ALICE, client: clients.get(ALICE), switchAccount } as never);
  });
  afterEach(() => {
    for (const stop of stops.splice(0)) stop();
    clients.clear();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('leaves this one, its messages saved first, and the next account shows', async () => {
    const flush = vi.fn(async () => { expect(clients.has(ALICE)).toBe(true); });
    stops.push(registerComposeFlush(flush));
    signedOutElsewhere(record(BOB));
    await settle();

    expect(flush).toHaveBeenCalledTimes(1);
    expect(switchAccount).toHaveBeenCalledWith(BOB);
    expect(listed()).toEqual([BOB]);
    expect(clients.has(ALICE)).toBe(false);
    // The slot can be somebody else's by now.
    expect(fetched.mock.calls.filter(([url, init]) => String(url).includes('/api/auth/') && init?.method === 'DELETE')).toEqual([]);
  });

  it('stays while a message can\'t be saved', async () => {
    stops.push(registerComposeFlush(async () => { throw new Error('refused'); }));
    signedOutElsewhere(record(BOB));
    await settle();
    expect(listed()).toEqual([ALICE, BOB]);
    expect(useAuthStore.getState().activeAccountId).toBe(ALICE);
    expect(clients.has(ALICE)).toBe(true);
  });

  it('starts the page again when no other account is connected', async () => {
    clients.delete(BOB);
    signedOutElsewhere(record(BOB));
    await settle();
    expect(replaceWindowLocation).toHaveBeenCalledTimes(1);
  });

  it('stays when it signed in again meanwhile', async () => {
    signedOutElsewhere(record(BOB));
    localStorage.setItem('account-sign-ins', record(ALICE, BOB));
    await settle();
    expect(listed()).toEqual([ALICE, BOB]);
  });

  it('is noticed by an answer for its slot, which every request names with the account', async () => {
    localStorage.setItem('account-sign-ins', JSON.stringify([{ id: 'carol@example.org@mail.example.org', cookieSlot: 0 }, { id: BOB, cookieSlot: 1 }]));
    fetched.mockImplementation(async () => new Response('{"error":"slot_of_other_account"}', { status: 409, headers: { 'X-JMAP-Cookie-Refused': '1' } }));
    await apiFetch('/api/webdav', { headers: { 'X-JMAP-Cookie-Slot': '0' } });
    const { headers } = fetched.mock.calls[0][1];
    expect(JSON.parse(decodeURIComponent(headers['X-JMAP-Cookie-Account']))).toEqual([SERVER, 'alice@example.org']);
    await settle();
    expect(listed()).toEqual([BOB]);
  });
});
