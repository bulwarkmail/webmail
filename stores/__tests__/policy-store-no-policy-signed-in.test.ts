import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (importOriginal) => ({ ...(await importOriginal<object>()), apiFetch: fetchMock }));

import { canDownload, canExport, canPrint, devicesForAccount, getStrictestDevices } from '@/lib/device-policy';
import { ALL_DEVICE_LIMITS } from '@/lib/admin/organisation-policy';
import { DEFAULT_POLICY } from '@/lib/admin/types';
import { remoteContentBlockedByOrg, remoteContentHeldBack } from '@/hooks/use-third-party-mode';
import { POLICY_ANSWER_WAIT_MS, POLICY_CACHE_KEY, usePolicyStore, whenPolicySettled } from '@/stores/policy-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';

// A page somebody is signed in to that has never got the organisation's
// policy (no answer, no copy in this browser) doesn't run as if the admin had
// set nothing: every device switch is on and remote pictures stay blocked
// until a policy loads. A slow answer shows nothing of that for ten seconds,
// and pages without an organisation's policy to miss never get there.

const ok = (policy: object, headers?: Record<string, string>) => new Response(JSON.stringify(policy), { headers });
const refused = () => new TypeError('Failed to fetch');
const never = () => new Promise<Response>(() => {});
const signIn = () => usePolicyStore.getState().setSignedIn(true);
const fetchPolicy = () => usePolicyStore.getState().fetchPolicy();
const state = () => usePolicyStore.getState();
/** How often the page asked for the policy, whatever it did when it got none there. */
const asked = () => fetchMock.mock.calls.filter(([url]) => url === '/api/admin/policy').length;

function expectStrict() {
  expect(state().missing).toBe(true);
  expect(devicesForAccount(null)).toEqual(ALL_DEVICE_LIMITS);
  expect([canDownload(), canExport(), canPrint()]).toEqual([false, false, false]);
  expect(getStrictestDevices().watermark).toBe(true);
  expect(remoteContentBlockedByOrg()).toBe(true);
}

function expectOpen() {
  expect(state().missing).toBe(false);
  expect([canDownload(), canExport(), canPrint()]).toEqual([true, true, true]);
  expect(getStrictestDevices().watermark).toBe(false);
  expect(remoteContentBlockedByOrg()).toBe(false);
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
  localStorage.clear();
  state().setSignedIn(false);
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, rawPolicy: { ...DEFAULT_POLICY }, loaded: false, fetching: false, source: 'none', partial: false, remembered: false, missing: false, subject: null });
});

afterEach(() => {
  state().setSignedIn(false);
  delete (window as { bulwarkDesktop?: unknown }).bulwarkDesktop;
  window.history.replaceState({}, '', '/');
  vi.useRealTimers();
});

describe('a signed-in page without a policy', () => {
  it('lets nothing out when the first policy fetch is refused', async () => {
    signIn();
    fetchMock.mockRejectedValueOnce(refused());
    await fetchPolicy();
    expectStrict();
  });

  it('lets nothing out when the server answers the first fetch with an error', async () => {
    signIn();
    fetchMock.mockResolvedValueOnce(new Response('unavailable', { status: 503 }));
    await fetchPolicy();
    expectStrict();
  });

  it('goes by the session the browser keeps until the auth store has spoken', async () => {
    vi.resetModules();
    localStorage.setItem('auth-storage', JSON.stringify({ state: { isAuthenticated: true }, version: 0 }));
    const { usePolicyStore: fresh } = await import('@/stores/policy-store');
    fetchMock.mockRejectedValueOnce(refused());
    await fresh.getState().fetchPolicy();
    expect(fresh.getState().missing).toBe(true);
    expect(fresh.getState().policy.organisation?.devices.noDownloads).toBe(true);
    fresh.getState().setSignedIn(false);
  });

  it('shows nothing of it while a first answer is slow, and takes the strict values after ten seconds', async () => {
    signIn();
    fetchMock.mockReturnValueOnce(never());
    void fetchPolicy();
    const seen: boolean[] = [];
    const stop = usePolicyStore.subscribe((now) => seen.push(now.missing));
    await vi.advanceTimersByTimeAsync(POLICY_ANSWER_WAIT_MS - 1);
    expectOpen();
    expect(seen).not.toContain(true);
    await vi.advanceTimersByTimeAsync(1);
    expectStrict();
    stop();
  });

  it('never turns strict in between when the answer comes within that time', async () => {
    signIn();
    let release!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => { release = resolve; }));
    const seen: boolean[] = [];
    const stop = usePolicyStore.subscribe((now) => seen.push(now.missing || now.policy.organisation?.devices?.noDownloads === true));
    const fetching = fetchPolicy();
    await vi.advanceTimersByTimeAsync(9_000);
    release(ok({ ...DEFAULT_POLICY }));
    await fetching;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(seen).not.toContain(true);
    expectOpen();
    expect(asked()).toBe(1);
    stop();
  });

  it('counts the ten seconds from the first unanswered fetch, not from the last one started', async () => {
    signIn();
    fetchMock.mockImplementation(never);
    void fetchPolicy();
    await vi.advanceTimersByTimeAsync(6_000);
    void fetchPolicy();
    await vi.advanceTimersByTimeAsync(4_000);
    expectStrict();
  });

  it('counts the public part from before the sign-in as no policy once the full one fails', async () => {
    fetchMock.mockResolvedValueOnce(ok({ ...DEFAULT_POLICY, organisation: undefined, scopes: [], restrictions: { density: { locked: true, value: 'compact' } } }, { 'X-Bulwark-Policy-Scope': 'public' }));
    await fetchPolicy();
    expect(state()).toMatchObject({ partial: true, missing: false });
    signIn();
    fetchMock.mockRejectedValueOnce(refused());
    await fetchPolicy();
    expectStrict();
    // What the public part did say stays.
    expect(state().isSettingLocked('density')).toBe(true);
  });

  it('asks for the policy itself when the config, which it usually follows, never comes', async () => {
    vi.resetModules();
    fetchMock.mockRejectedValue(refused());
    const { usePolicyStore: fresh } = await import('@/stores/policy-store');
    fresh.getState().setSignedIn(true);
    await vi.advanceTimersByTimeAsync(POLICY_ANSWER_WAIT_MS - 1);
    expect(asked()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked()).toBe(1);
    expect(fresh.getState().missing).toBe(true);
    fresh.getState().setSignedIn(false);
  });

  it("doesn't ask on its own once there is a policy, or a request for one on its way", async () => {
    signIn();
    usePolicyStore.setState({ source: 'server', loaded: true });
    await vi.advanceTimersByTimeAsync(POLICY_ANSWER_WAIT_MS * 2);
    expect(asked()).toBe(0);

    state().setSignedIn(false);
    usePolicyStore.setState({ source: 'none', loaded: false });
    signIn();
    await vi.advanceTimersByTimeAsync(5_000);
    fetchMock.mockImplementation(never);
    void fetchPolicy();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(asked()).toBe(1);
  });

  it('asks again after a sign-in when the sign-in page got no policy', async () => {
    fetchMock.mockRejectedValueOnce(refused());
    await fetchPolicy();
    expect(state()).toMatchObject({ source: 'fallback', missing: false });
    fetchMock.mockResolvedValueOnce(ok({ ...DEFAULT_POLICY, forceEnabledPlugins: ['notes'] }));
    signIn();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toBe(2);
    expect(state()).toMatchObject({ source: 'server', missing: false });
  });

  it('never asks for a device wipe', async () => {
    signIn();
    fetchMock.mockRejectedValueOnce(refused());
    await fetchPolicy();
    expect(devicesForAccount(null).wipeOnForcedSignOut).toBe(false);
    expect(state().getOrganisation().session).toMatchObject({ idleMinutes: 0, maxHours: 0 });
  });

  it("leaves the remote content setting the user chose as it is, so it's back afterwards", async () => {
    useSettingsStore.getState().updateSetting('externalContentPolicy', 'allow');
    signIn();
    fetchMock.mockRejectedValueOnce(refused());
    await fetchPolicy();
    expect(remoteContentHeldBack()).toBe(true);
    expect(useSettingsStore.getState().externalContentPolicy).toBe('allow');

    fetchMock.mockResolvedValueOnce(ok({ ...DEFAULT_POLICY }));
    await fetchPolicy();
    expect(remoteContentHeldBack()).toBe(false);
    expect(useSettingsStore.getState().externalContentPolicy).toBe('allow');
  });
});

describe('a signed-in page the server only gives the public part', () => {
  // The server couldn't store the sign-in, so it answers this page as one nobody is signed in to, every time.
  const publicPart = () => ok({ ...DEFAULT_POLICY, organisation: undefined, scopes: [] }, { 'X-Bulwark-Policy-Scope': 'public' });

  it('goes on with it when later fetches fail or are never answered', async () => {
    signIn();
    fetchMock.mockImplementation(async () => publicPart());
    await fetchPolicy();
    expect(state()).toMatchObject({ source: 'server', partial: true, missing: false });

    const seen: boolean[] = [];
    const stop = usePolicyStore.subscribe((now) => seen.push(now.missing));
    fetchMock.mockImplementation(() => Promise.reject(refused()));
    await fetchPolicy();
    fetchMock.mockImplementation(async () => publicPart());
    await fetchPolicy();
    fetchMock.mockImplementation(never);
    void fetchPolicy();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(seen).not.toContain(true);
    expectOpen();
    stop();
  });

  it("also when it is word for word what the sign-in page got", async () => {
    fetchMock.mockImplementation(async () => publicPart());
    await fetchPolicy();
    signIn();
    await fetchPolicy();
    fetchMock.mockImplementation(() => Promise.reject(refused()));
    await fetchPolicy();
    expectOpen();
  });

  it("doesn't stand for the next login", async () => {
    signIn();
    fetchMock.mockImplementation(async () => publicPart());
    await fetchPolicy();
    state().setSignedIn(false);
    signIn();
    fetchMock.mockImplementation(() => Promise.reject(refused()));
    await fetchPolicy();
    expectStrict();
  });
});

describe('the way out of it', () => {
  it('opens up once the server sends a policy that allows it', async () => {
    signIn();
    fetchMock.mockRejectedValueOnce(refused());
    await fetchPolicy();
    fetchMock.mockResolvedValueOnce(ok({ ...DEFAULT_POLICY }));
    await fetchPolicy();
    expectOpen();
    expect(state().source).toBe('server');
  });

  it("keeps what the policy itself forbids", async () => {
    signIn();
    fetchMock.mockRejectedValueOnce(refused());
    await fetchPolicy();
    fetchMock.mockResolvedValueOnce(ok({ ...DEFAULT_POLICY, organisation: { devices: { noPrint: true } } }));
    await fetchPolicy();
    expect(state().missing).toBe(false);
    expect([canDownload(), canExport(), canPrint()]).toEqual([true, true, false]);
  });

  it('asks again by itself, each time after a longer pause, and stops once it has a policy', async () => {
    signIn();
    fetchMock.mockImplementation(() => Promise.reject(refused()));
    await fetchPolicy();
    const strictPolicy = state().policy;
    const at: number[] = [];
    const start = Date.now();
    fetchMock.mockImplementation((url: string) => { if (url === '/api/admin/policy') at.push(Date.now() - start); return Promise.reject(refused()); });
    await vi.advanceTimersByTimeAsync(75_000);
    expect(at).toEqual([5_000, 15_000, 35_000, 75_000]);
    // A try that brings nothing changes nothing on screen.
    expect(state().policy).toBe(strictPolicy);

    await vi.advanceTimersByTimeAsync(60 * 60_000);
    const pauses = at.slice(1).map((time, index) => time - at[index]);
    expect(Math.max(...pauses)).toBe(5 * 60_000);

    fetchMock.mockImplementation(() => Promise.resolve(ok({ ...DEFAULT_POLICY })));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expectOpen();
    const calls = asked();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(asked()).toBe(calls);
  });

  it('asks at once when the browser is back on the network, and only while it has none', async () => {
    signIn();
    fetchMock.mockImplementation(() => Promise.reject(refused()));
    await fetchPolicy();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    fetchMock.mockReset();
    fetchMock.mockImplementation(() => Promise.resolve(ok({ ...DEFAULT_POLICY })));
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expectOpen();
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toBe(1);
  });

  it('asks again when the server takes a request and never answers it', async () => {
    signIn();
    fetchMock.mockImplementation(never);
    void fetchPolicy();
    await vi.advanceTimersByTimeAsync(POLICY_ANSWER_WAIT_MS);
    fetchMock.mockImplementation(() => Promise.resolve(ok({ ...DEFAULT_POLICY })));
    await vi.advanceTimersByTimeAsync(5_000);
    expectOpen();
  });

  it('takes a late answer to the fetch it gave up waiting for', async () => {
    signIn();
    let release!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((resolve) => { release = resolve; }));
    const fetching = fetchPolicy();
    await vi.advanceTimersByTimeAsync(POLICY_ANSWER_WAIT_MS + 1_000);
    expectStrict();
    release(ok({ ...DEFAULT_POLICY }));
    await fetching;
    expectOpen();
  });

  it('goes back to the defaults when the page signs out', async () => {
    signIn();
    fetchMock.mockRejectedValue(refused());
    await fetchPolicy();
    expectStrict();
    const calls = asked();
    state().setSignedIn(false);
    expectOpen();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(asked()).toBe(calls);
  });
});

describe('sending meanwhile', () => {
  it("doesn't wait for a policy that failed to load", async () => {
    signIn();
    fetchMock.mockRejectedValueOnce(refused());
    await fetchPolicy();
    let settled = false;
    void whenPolicySettled().then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);
  });

  it('waits for a held-back fetch no longer than before', async () => {
    signIn();
    fetchMock.mockReturnValueOnce(never());
    void fetchPolicy();
    let settled = false;
    void whenPolicySettled().then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(settled).toBe(true);
  });
});

describe('pages with no policy to miss', () => {
  async function failThenWait() {
    fetchMock.mockImplementation(() => Promise.reject(refused()));
    await fetchPolicy();
    fetchMock.mockImplementation(never);
    void fetchPolicy();
    await vi.advanceTimersByTimeAsync(60_000);
  }

  it('a page nobody is signed in to keeps the defaults', async () => {
    await failThenWait();
    expectOpen();
    expect(state()).toMatchObject({ source: 'fallback', loaded: true });
    expect(asked()).toBe(2);
  });

  it('an instance that sets no policy answers with the defaults, and a later outage changes nothing', async () => {
    signIn();
    fetchMock.mockResolvedValueOnce(ok({ ...DEFAULT_POLICY }));
    await fetchPolicy();
    expectOpen();
    await failThenWait();
    expectOpen();
    expect(state().source).toBe('server');
  });

  it('a policy an earlier visit loaded stays in force', async () => {
    signIn();
    localStorage.setItem(POLICY_CACHE_KEY, JSON.stringify({ ...DEFAULT_POLICY, organisation: { devices: { noExport: true } } }));
    await failThenWait();
    expect(state()).toMatchObject({ source: 'cache', missing: false });
    expect([canDownload(), canExport(), canPrint()]).toEqual([true, false, true]);
  });

  it('that policy stays in force when its copy goes from the browser meanwhile', async () => {
    signIn();
    localStorage.setItem(POLICY_CACHE_KEY, JSON.stringify({ ...DEFAULT_POLICY, organisation: { devices: { noExport: true } } }));
    fetchMock.mockRejectedValueOnce(refused());
    await fetchPolicy();
    localStorage.removeItem(POLICY_CACHE_KEY);
    await failThenWait();
    expect(state()).toMatchObject({ source: 'cache', missing: false });
    expect([canDownload(), canExport(), canPrint()]).toEqual([true, false, true]);
  });

  it('a pop-out window', async () => {
    window.history.replaceState({}, '', '/en/popout/message/m1');
    signIn();
    await failThenWait();
    expectOpen();
  });

  it('a window of the desktop app', async () => {
    (window as { bulwarkDesktop?: unknown }).bulwarkDesktop = { version: 1 };
    signIn();
    await failThenWait();
    expectOpen();
  });

  it("the desktop app's own build", async () => {
    vi.stubEnv('NEXT_PUBLIC_BULWARK_DESKTOP', '1');
    vi.resetModules();
    try {
      const { usePolicyStore: fresh } = await import('@/stores/policy-store');
      fresh.getState().setSignedIn(true);
      fetchMock.mockRejectedValueOnce(refused());
      await fresh.getState().fetchPolicy();
      expect(fresh.getState()).toMatchObject({ source: 'fallback', missing: false });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('the demo, while a real sign-in in its place counts', async () => {
    useAuthStore.setState({ isAuthenticated: true, isDemoMode: true });
    await failThenWait();
    expectOpen();
    useAuthStore.setState({ isAuthenticated: false, isDemoMode: false });
    usePolicyStore.setState({ source: 'none', loaded: false });
    fetchMock.mockImplementation(() => Promise.reject(refused()));
    useAuthStore.setState({ isAuthenticated: true });
    await vi.advanceTimersByTimeAsync(0);
    expectStrict();
    useAuthStore.setState({ isAuthenticated: false });
    expectOpen();
  });
});

describe('Lite', () => {
  async function liteStore() {
    vi.stubEnv('NEXT_PUBLIC_BULWARK_LITE', '1');
    vi.resetModules();
    const { usePolicyStore: fresh } = await import('@/stores/policy-store');
    fresh.getState().setSignedIn(true);
    return fresh;
  }
  const noFile = () => new Response('not found', { status: 404 });

  afterEach(() => vi.unstubAllEnvs());

  it('takes a missing policy.json for an answer: nothing is set', async () => {
    const store = await liteStore();
    fetchMock.mockResolvedValueOnce(noFile());
    await store.getState().fetchPolicy();
    expect(store.getState()).toMatchObject({ source: 'server', missing: false });
    expect(store.getState().policy.organisation?.devices.noDownloads).toBe(false);
  });

  it('remembers that answer for a visit whose request fails', async () => {
    const first = await liteStore();
    fetchMock.mockResolvedValueOnce(noFile());
    await first.getState().fetchPolicy();
    first.getState().setSignedIn(false);

    const second = await liteStore();
    fetchMock.mockRejectedValueOnce(refused());
    await second.getState().fetchPolicy();
    expect(second.getState()).toMatchObject({ source: 'cache', missing: false });
    expect(second.getState().policy.organisation?.devices.noDownloads).toBe(false);
    second.getState().setSignedIn(false);
  });

  it('takes the strict values when the request fails and no answer was ever kept', async () => {
    const store = await liteStore();
    fetchMock.mockResolvedValueOnce(new Response('bad gateway', { status: 502 }));
    await store.getState().fetchPolicy();
    expect(store.getState()).toMatchObject({ source: 'fallback', missing: true });
    expect(store.getState().policy.organisation?.devices).toEqual(ALL_DEVICE_LIMITS);
    // What Lite can't do stays off either way.
    expect(store.getState().isFeatureEnabled('pluginsEnabled')).toBe(false);
    store.getState().setSignedIn(false);
  });
});
