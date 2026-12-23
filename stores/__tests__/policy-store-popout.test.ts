import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (importOriginal) => ({ ...(await importOriginal<object>()), apiFetch: fetchMock }));

import { ALL_DEVICE_LIMITS } from '@/lib/admin/organisation-policy';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { canDownload, canExport, canPrint, devicesForAccount } from '@/lib/device-policy';
import { POLICY_ANSWER_WAIT_MS, POLICY_CACHE_KEY, usePolicyStore, whenPolicySettled } from '@/stores/policy-store';

// A message or a composer in a browser window of its own asks the server for
// the policy itself and goes by the copy this browser keeps when that fails.
// With neither it holds to the strict values, like the main window.

const NO_PRINT = { ...DEFAULT_POLICY, organisation: { devices: { noPrint: true } } };
const refused = () => Promise.reject(new TypeError('Failed to fetch'));
const state = () => usePolicyStore.getState();
const fetchPolicy = () => state().fetchPolicy();
const outlets = () => [canDownload(), canExport(), canPrint()];
const asked = () => fetchMock.mock.calls.filter(([url]) => url === '/api/admin/policy').length;

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset().mockImplementation(refused);
  localStorage.clear();
  window.history.replaceState({}, '', '/en/popout/message/m1');
  state().setSignedIn(false);
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, rawPolicy: { ...DEFAULT_POLICY }, loaded: false, fetching: false, source: 'none', partial: false, remembered: false, missing: false, subject: null });
  state().setSignedIn(true);
});

afterEach(() => {
  state().setSignedIn(false);
  window.history.replaceState({}, '', '/');
  vi.useRealTimers();
});

describe('a pop-out window', () => {
  it('goes by what the server answers, however old the copy in this browser is', async () => {
    localStorage.setItem(POLICY_CACHE_KEY, JSON.stringify(DEFAULT_POLICY));
    fetchMock.mockImplementation(async () => Response.json(NO_PRINT));
    await fetchPolicy();
    expect(asked()).toBe(1);
    expect(state()).toMatchObject({ source: 'server', missing: false });
    expect(outlets()).toEqual([true, true, false]);
  });

  it('goes by the copy when the server is out of reach, and never calls that the server\'s word', async () => {
    localStorage.setItem(POLICY_CACHE_KEY, JSON.stringify(NO_PRINT));
    await fetchPolicy();
    // The outbox sends what waited only on the server's word.
    expect(state()).toMatchObject({ source: 'cache', missing: false });
    expect(outlets()).toEqual([true, true, false]);
  });

  it('holds to the strict values with neither, and still sends', async () => {
    await fetchPolicy();
    expect(state().missing).toBe(true);
    expect(devicesForAccount(null)).toEqual(ALL_DEVICE_LIMITS);
    expect(outlets()).toEqual([false, false, false]);
    let settled = false;
    void whenPolicySettled().then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
  });

  it('shows nothing of it while a first answer is slow', async () => {
    fetchMock.mockImplementation(() => new Promise(() => {}));
    void fetchPolicy();
    await vi.advanceTimersByTimeAsync(POLICY_ANSWER_WAIT_MS - 1);
    expect(outlets()).toEqual([true, true, true]);
    await vi.advanceTimersByTimeAsync(1);
    expect(outlets()).toEqual([false, false, false]);
  });

  it('asks again with the pauses of the main window, and opens up with the answer', async () => {
    await fetchPolicy();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(asked()).toBe(2);
    fetchMock.mockImplementation(async () => Response.json(NO_PRINT));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(asked()).toBe(3);
    expect(outlets()).toEqual([true, true, false]);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(asked()).toBe(3);
  });

  it.each([
    ['the whole policy', {}],
    ['only the public part', { 'X-Bulwark-Policy-Scope': 'public' }],
  ])("doesn't turn strict later when it once had %s", async (_, headers) => {
    fetchMock.mockImplementation(async () => new Response(JSON.stringify(DEFAULT_POLICY), { headers: headers as Record<string, string> }));
    await fetchPolicy();
    localStorage.clear();
    fetchMock.mockImplementation(refused);
    await fetchPolicy();
    expect(state()).toMatchObject({ source: 'server', missing: false });
    expect(outlets()).toEqual([true, true, true]);
  });

  it("isn't held to the strict values in the desktop app", async () => {
    (window as { bulwarkDesktop?: unknown }).bulwarkDesktop = { version: 1 };
    try {
      await fetchPolicy();
      expect(state()).toMatchObject({ source: 'fallback', missing: false });
      expect(outlets()).toEqual([true, true, true]);
    } finally {
      delete (window as { bulwarkDesktop?: unknown }).bulwarkDesktop;
    }
  });
});
