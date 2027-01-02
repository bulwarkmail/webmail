import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const replaceWindowLocation = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (original) => ({ ...(await original<typeof import('@/lib/browser-navigation')>()), replaceWindowLocation }));
vi.mock('@/stores/toast-store', () => ({ toast: { error: toastError, success: vi.fn(), info: vi.fn() }, useToastStore: { getState: () => ({}) } }));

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
    sessionStorage.clear();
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

describe('a slot that is refused again after the page started again', () => {
  const SIGNED_IN = 1_700_000_000_000;
  /** Closes the page before: what it still hears is nothing to it. */
  let closePage = () => {};

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });
  afterEach(() => {
    closePage();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** A page loaded anew, of which only the browser's storage is left from before. */
  async function loadPage(signedInAt: number) {
    closePage();
    vi.resetModules();
    const page = {
      ...await import('@/lib/auth/slot-account'),
      ...await import('../auth/connected-clients'),
      ...await import('../account-store'),
      ...await import('../auth-store'),
    };
    const client = { disconnect };
    page.useAccountStore.setState({ accounts: [{ ...entry(ALICE, 0), signedInAt }] as never, activeAccountId: ALICE });
    page.clients.set(ALICE, client as never);
    page.useAuthStore.setState({ isAuthenticated: true, activeAccountId: ALICE, client } as never);
    closePage = () => page.clients.clear();
    return { refuseSlot: () => page.noteSlotAnswer(new Response(null, { status: 409, headers: { [page.SLOT_REFUSED_HEADER]: '1' } }), { [page.SLOT_HEADER]: '0' }) };
  }
  async function loadRefusedPage(signedInAt: number) {
    const page = await loadPage(signedInAt);
    page.refuseSlot();
    await settle();
    return page;
  }
  const signOutElsewhere = () => window.dispatchEvent(new StorageEvent('storage', { key: 'account-sign-ins', oldValue: record(ALICE, BOB), newValue: record(BOB) }));

  it('asks for a new sign-in instead of starting again', async () => {
    await loadRefusedPage(SIGNED_IN);
    expect(replaceWindowLocation).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
    disconnect.mockClear();

    await loadRefusedPage(SIGNED_IN);
    expect(replaceWindowLocation).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(toastError).toHaveBeenCalledExactlyOnceWith('Your session could not be renewed', 'Sign in again to continue.'));
    expect(disconnect).not.toHaveBeenCalled();
  });

  it('notes that without the address, which would outlive the sign-out', async () => {
    await loadRefusedPage(SIGNED_IN);
    expect(Object.keys(sessionStorage).filter((key) => key.includes(String(SIGNED_IN)))).toHaveLength(1);
    expect(Object.keys(sessionStorage).join()).not.toContain(ALICE);
  });

  it('starts again once more for a new sign-in', async () => {
    await loadRefusedPage(SIGNED_IN);
    await loadRefusedPage(SIGNED_IN + 1);
    expect(replaceWindowLocation).toHaveBeenCalledTimes(2);
    expect(toastError).not.toHaveBeenCalled();

    await loadRefusedPage(SIGNED_IN + 1);
    await vi.waitFor(() => expect(toastError).toHaveBeenCalledOnce());
    expect(replaceWindowLocation).toHaveBeenCalledTimes(2);
  });

  it('says so once, however many requests are refused', async () => {
    await loadRefusedPage(SIGNED_IN);
    const page = await loadRefusedPage(SIGNED_IN);
    page.refuseSlot();
    await settle();
    await vi.waitFor(() => expect(toastError).toHaveBeenCalledOnce());
    expect(replaceWindowLocation).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['', async () => { await loadPage(SIGNED_IN); }],
    [', also once the slot was refused again', async () => { await loadRefusedPage(SIGNED_IN); }],
    [', also right after the slot was refused again', async () => { (await loadPage(SIGNED_IN)).refuseSlot(); }],
  ])('still leaves when another window signs the account out%s', async (_when, load) => {
    await loadRefusedPage(SIGNED_IN);
    await load();
    disconnect.mockClear();
    signOutElsewhere();
    await settle();
    expect(replaceWindowLocation).toHaveBeenCalledTimes(2);
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('starts again for a refused slot when it did so before for a sign-out only', async () => {
    await loadPage(SIGNED_IN);
    signOutElsewhere();
    await settle();
    expect(replaceWindowLocation).toHaveBeenCalledTimes(1);

    await loadRefusedPage(SIGNED_IN);
    expect(replaceWindowLocation).toHaveBeenCalledTimes(2);
    expect(toastError).not.toHaveBeenCalled();
  });

  it('starts again where the browser refuses storage', async () => {
    const refuse = vi.fn(() => { throw new DOMException('refused', 'SecurityError'); });
    vi.stubGlobal('sessionStorage', { getItem: refuse, setItem: refuse, removeItem: refuse });
    await loadRefusedPage(SIGNED_IN);
    expect(refuse).toHaveBeenCalledWith(expect.stringContaining(String(SIGNED_IN)));
    expect(refuse).toHaveBeenCalledWith(expect.stringContaining(String(SIGNED_IN)), '1');
    expect(replaceWindowLocation).toHaveBeenCalledTimes(1);
    expect(toastError).not.toHaveBeenCalled();
  });
});
