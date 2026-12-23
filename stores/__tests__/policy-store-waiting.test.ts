import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (importOriginal) => ({ ...(await importOriginal<object>()), apiFetch: fetchMock }));

import { DEFAULT_POLICY } from '@/lib/admin/types';

const KEY = 'bulwark-policy-last';
const RULES = { ...DEFAULT_POLICY, organisation: { devices: { noDownloads: true } } };
const full = (body: object = RULES, domains = 'a.test') => new Response(JSON.stringify(body), { headers: { 'X-Bulwark-Policy-Domains': domains } });
const publicPart = () => new Response(JSON.stringify({ ...DEFAULT_POLICY, organisation: undefined, scopes: [] }), { headers: { 'X-Bulwark-Policy-Scope': 'public' } });
const active = (login: string) => localStorage.setItem('auth-storage', JSON.stringify({ state: { isAuthenticated: true, activeAccountId: login }, version: 0 }));
const signedOut = () => localStorage.removeItem('auth-storage');
async function load() { vi.resetModules(); const { usePolicyStore } = await import('@/stores/policy-store'); return usePolicyStore; }
type Store = Awaited<ReturnType<typeof load>>;
const off = (s: Store) => s.getState().policy.organisation?.devices?.noDownloads === true;
/** Takes the abort, answers after ms of (fake) time. */
const slow = (body: object, ms: number) => (_: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
  init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
  setTimeout(() => resolve(full(body)), ms);
});

let store: Store;
beforeEach(() => { vi.useFakeTimers(); localStorage.clear(); fetchMock.mockReset(); });
afterEach(() => { store?.getState().setSignedIn(false); vi.useRealTimers(); });

describe('whoever waits for a policy request', () => {
  it.each(['fetchPolicy', 'refreshIfPartial', 'fetchPolicyIfOlder'] as const)('through %s goes on with the answer of the request that took its place', async (how) => {
    active('a'); store = await load(); store.getState().setSignedIn(true);
    fetchMock.mockImplementation(async () => full(DEFAULT_POLICY));
    if (how === 'refreshIfPartial') { localStorage.setItem(KEY, JSON.stringify({ ...DEFAULT_POLICY, __login: 'a' })); fetchMock.mockImplementation(async () => { throw new TypeError('x'); }); }
    await store.getState().fetchPolicy();
    fetchMock.mockImplementation(slow(RULES, 2_000));
    let seen: boolean | null = null;
    const wait = how === 'fetchPolicy' ? store.getState().fetchPolicy() : how === 'refreshIfPartial' ? store.getState().refreshIfPartial() : store.getState().fetchPolicyIfOlder(0);
    void wait.then(() => { seen = off(store); });
    await vi.advanceTimersByTimeAsync(500);
    void store.getState().fetchPolicy();
    await vi.advanceTimersByTimeAsync(500);
    void store.getState().fetchPolicy();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(seen).toBe(true);
  });
  it('is always released: replaced five times, held back, signed out in between, server down', async () => {
    active('a'); store = await load(); store.getState().setSignedIn(true);
    let released = 0; let waiting = 0;
    const wait = (p: Promise<unknown>) => { waiting++; void p.then(() => { released++; }); };
    fetchMock.mockImplementation((_: string, init?: RequestInit) => new Promise((_r, reject) => { init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))); }));
    for (let i = 0; i < 5; i++) { wait(store.getState().fetchPolicy()); wait(store.getState().fetchPolicyIfOlder(0)); await vi.advanceTimersByTimeAsync(300); }
    store.getState().setSignedIn(false); signedOut();
    wait(store.getState().fetchPolicyIfOlder(0));
    await vi.advanceTimersByTimeAsync(31_000);
    expect(released).toBe(waiting);
    active('b'); fetchMock.mockImplementation(async () => new Response('x', { status: 503 }));
    store.getState().setSignedIn(true);
    wait(store.getState().fetchPolicyIfOlder(0)); wait(store.getState().fetchPolicy()); wait(store.getState().fetchPolicy());
    await vi.advanceTimersByTimeAsync(1_000);
    expect(released).toBe(waiting);
  });
});

describe('the policy kept for the next visit', () => {
  it('stays while only the public part comes', async () => {
    active('a'); store = await load(); store.getState().setSignedIn(true);
    fetchMock.mockImplementation(async () => full()); await store.getState().fetchPolicy();
    store = await load(); store.getState().setSignedIn(true);
    fetchMock.mockImplementation(async () => publicPart()); await store.getState().fetchPolicy();
    expect(off(store)).toBe(true);
  });
  it('goes with the login the user switched to', async () => {
    active('a'); store = await load(); store.getState().setSignedIn(true);
    fetchMock.mockImplementation(async () => full()); await store.getState().fetchPolicy();
    active('b'); store.getState().keepCopyFor('b');
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual({ ...RULES, __login: 'b' });
    store = await load(); store.getState().setSignedIn(true);
    fetchMock.mockImplementation(async () => publicPart()); await store.getState().fetchPolicy();
    expect(off(store)).toBe(true);
  });
  it('is used for another login of this browser when the request fails', async () => {
    localStorage.setItem(KEY, JSON.stringify({ ...RULES, __login: 'a' }));
    active('b'); store = await load(); store.getState().setSignedIn(true);
    fetchMock.mockImplementation(async () => { throw new TypeError('x'); }); await store.getState().fetchPolicy();
    expect(off(store)).toBe(true);
  });
  it('is not for the next login on the same page when its own ended before the first answer', async () => {
    localStorage.setItem(KEY, JSON.stringify({ ...RULES, __login: 'a' }));
    active('a'); store = await load(); store.getState().setSignedIn(true);
    store.getState().setSignedIn(false); signedOut(); localStorage.removeItem(KEY);
    active('b'); store.getState().setSignedIn(true);
    fetchMock.mockImplementation(async () => publicPart()); await store.getState().refreshIfPartial();
    expect(off(store)).toBe(false);
  });
  it('is asked about once per call, whatever the server says', async () => {
    localStorage.setItem(KEY, JSON.stringify({ ...RULES, __login: 'a' }));
    active('a'); store = await load(); store.getState().setSignedIn(true);
    for (const [answer, per] of [[async () => publicPart(), 1], [async () => new Response('x', { status: 503 }), 2]] as const) {
      fetchMock.mockReset(); fetchMock.mockImplementation(answer);
      for (let i = 0; i < 3; i++) await store.getState().refreshIfPartial();
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(fetchMock.mock.calls.length).toBe(3 * per);
      expect(store.getState()).toMatchObject({ source: 'cache', partial: false }); expect(off(store)).toBe(true);
    }
  });
});
