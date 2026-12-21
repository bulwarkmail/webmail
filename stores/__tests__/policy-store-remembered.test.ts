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

  it('is not used for another login', async () => {
    signedInAs('login-b');
    localStorage.setItem('bulwark-policy-last', JSON.stringify({ ...TEAMS_ON, __login: 'login-a' }));
    const store = await freshStore();
    expect(store.getState().rawPolicy.organisation?.teamMailboxes?.enabled).not.toBe(true);
    expect(store.getState().remembered).toBe(false);
  });
});
