import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POLICY } from '@/lib/admin/types';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', () => ({ apiFetch: fetchMock }));

// After a reload the page is drawn with the policy the same login's last
// visit kept, so parts the policy turns on (team mailboxes) are there from
// the first render. It is not the organisation's word until the fetch
// answers, and the answer replaces it.

const TEAMS_ON = { ...DEFAULT_POLICY, organisation: { teamMailboxes: { enabled: true } } };

function signedInAs(login: string) {
  localStorage.setItem('auth-storage', JSON.stringify({ state: { isAuthenticated: true, activeAccountId: login }, version: 0 }));
}

async function freshStore() {
  vi.resetModules();
  return (await import('@/stores/policy-store')).usePolicyStore;
}

beforeEach(() => {
  localStorage.clear();
  fetchMock.mockReset();
});

afterEach(() => {
  localStorage.clear();
});

describe('the policy kept by the last visit', () => {
  it('draws the first render and gives way to the fetched policy', async () => {
    signedInAs('login-a');
    localStorage.setItem('bulwark-policy-last', JSON.stringify({ ...TEAMS_ON, __login: 'login-a' }));
    const store = await freshStore();
    expect(store.getState().rawPolicy.organisation?.teamMailboxes?.enabled).toBe(true);
    expect(store.getState()).toMatchObject({ loaded: false, remembered: true, source: 'none' });

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(DEFAULT_POLICY)));
    await store.getState().fetchPolicy();
    expect(store.getState().rawPolicy.organisation?.teamMailboxes?.enabled).not.toBe(true);
    expect(store.getState()).toMatchObject({ loaded: true, remembered: false, source: 'server' });
  });

  it('stays in force while the server, not knowing the sign-in yet, gives the public part, and the whole policy is asked for after the sign-in', async () => {
    signedInAs('login-a');
    localStorage.setItem('bulwark-policy-last', JSON.stringify({ ...TEAMS_ON, __login: 'login-a' }));
    const store = await freshStore();
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(DEFAULT_POLICY), { headers: { 'X-Bulwark-Policy-Scope': 'public' } }));
    await store.getState().fetchPolicy();
    expect(store.getState().rawPolicy.organisation?.teamMailboxes?.enabled).toBe(true);
    expect(store.getState()).toMatchObject({ loaded: true, partial: false, source: 'cache' });

    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(DEFAULT_POLICY)));
    await store.getState().refreshIfPartial();
    expect(store.getState().rawPolicy.organisation?.teamMailboxes?.enabled).not.toBe(true);
    expect(store.getState()).toMatchObject({ source: 'server', partial: false });

    await store.getState().refreshIfPartial();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('is waited past by whoever waits for a request that another one replaced', async () => {
    signedInAs('login-a');
    localStorage.setItem('bulwark-policy-last', JSON.stringify({ ...TEAMS_ON, __login: 'login-a' }));
    const store = await freshStore();
    let answer!: (response: Response) => void;
    fetchMock.mockImplementationOnce((_url: string, init?: RequestInit) => new Promise((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }));
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    void store.getState().fetchPolicy();
    let teams: boolean | undefined;
    const waiting = store.getState().fetchPolicyIfOlder(0).then(() => { teams = store.getState().rawPolicy.organisation?.teamMailboxes?.enabled; });
    const second = store.getState().fetchPolicy();
    await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    answer(new Response(JSON.stringify(DEFAULT_POLICY)));
    await Promise.all([second, waiting]);
    expect(teams).not.toBe(true);
  });

  it('is not used for another login', async () => {
    signedInAs('login-b');
    localStorage.setItem('bulwark-policy-last', JSON.stringify({ ...TEAMS_ON, __login: 'login-a' }));
    const store = await freshStore();
    expect(store.getState().rawPolicy.organisation?.teamMailboxes?.enabled).not.toBe(true);
    expect(store.getState().remembered).toBe(false);
  });
});
