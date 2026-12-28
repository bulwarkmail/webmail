import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (importOriginal) => ({ ...(await importOriginal<object>()), apiFetch: fetchMock }));

import { DEFAULT_POLICY } from '@/lib/admin/types';
import { canDownload } from '@/lib/device-policy';
import { usePolicyStore } from '@/stores/policy-store';

// Requests somebody takes and never answers. A browser opens only a few
// connections to one host, shared by all its tabs, so a page without a policy
// that asks again gives the old request up first and has one open at a time.

const FIRST = '/api/admin/policy';
const SECOND = '/api/policy';
const state = () => usePolicyStore.getState();

interface Sent { url: string; at: number; signal: AbortSignal; done: boolean }
let sent: Sent[];
let start: number;
/** Requests that are neither answered nor given up. */
const open = () => sent.filter((request) => !request.done && !request.signal.aborted);

/** Answers each request after `seconds(url)`, or never. */
function server(seconds: (url: string) => number, body: object = DEFAULT_POLICY) {
  fetchMock.mockImplementation((url: string, init: RequestInit) => {
    const request: Sent = { url, at: (Date.now() - start) / 1000, signal: init.signal!, done: false };
    sent.push(request);
    return new Promise<Response>((resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
      const wait = seconds(url);
      if (Number.isFinite(wait)) setTimeout(() => { request.done = true; resolve(Response.json(body)); }, wait * 1000);
    });
  });
}

/** Whether the strict values applied, second by second. */
async function watch(seconds: number) {
  const strict: number[] = [];
  let most = 0;
  for (let second = 1; second <= seconds; second++) {
    await vi.advanceTimersByTimeAsync(1_000);
    if (state().missing) strict.push(second);
    most = Math.max(most, open().length);
  }
  return { strict, most };
}

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  start = Date.now();
  fetchMock.mockReset();
  localStorage.clear();
  state().setSignedIn(false);
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, rawPolicy: { ...DEFAULT_POLICY }, loaded: false, fetching: false, source: 'none', partial: false, remembered: false, missing: false, subject: null });
});

afterEach(() => {
  state().setSignedIn(false);
  vi.useRealTimers();
});

describe('policy requests that are held back', () => {
  it('never pile up, however long it goes on', async () => {
    server(() => Infinity);
    state().setSignedIn(true);
    void state().fetchPolicy();
    const { strict, most } = await watch(60 * 60);
    expect(most).toBe(1);
    expect(strict[0]).toBe(10);
    expect(sent.length).toBeGreaterThan(10);
    // Both addresses are asked in turn.
    expect(sent.slice(0, 4).map(({ url }) => url)).toEqual([FIRST, SECOND, FIRST, SECOND]);
  });

  it('send the page to the second address when only the first one hangs', async () => {
    server((url) => (url === SECOND ? 0 : Infinity));
    state().setSignedIn(true);
    void state().fetchPolicy();
    await vi.advanceTimersByTimeAsync(10_100);
    expect(sent.map(({ url, at }) => [url, at])).toEqual([[FIRST, 0], [SECOND, 10]]);
    expect(state()).toMatchObject({ source: 'server', missing: false });
    expect(open()).toEqual([]);
  });

  it('let the page recover once the server answers again', async () => {
    server(() => Infinity);
    state().setSignedIn(true);
    void state().fetchPolicy();
    await watch(60);
    server(() => 0);
    await watch(60);
    expect(state()).toMatchObject({ source: 'server', missing: false });
    expect(canDownload()).toBe(true);
  });

  it("don't keep a line out that needs a while for every answer", async () => {
    for (const seconds of [16, 30]) {
      state().setSignedIn(false);
      localStorage.clear();
      usePolicyStore.setState({ source: 'none', loaded: false, partial: false });
      server(() => seconds);
      state().setSignedIn(true);
      void state().fetchPolicy();
      const { strict } = await watch(3 * 60);
      expect(state()).toMatchObject({ source: 'server', missing: false });
      expect(strict.length).toBeLessThan(90);
    }
  });

  it('are given up when a new one starts, with an answer that comes for them left aside', async () => {
    server(() => 5);
    state().setSignedIn(true);
    void state().fetchPolicy();
    await vi.advanceTimersByTimeAsync(3_000);
    server(() => 0, { ...DEFAULT_POLICY, organisation: { devices: { noDownloads: true } } });
    await Promise.all([state().fetchPolicy(), vi.advanceTimersByTimeAsync(0)]);
    expect(sent.map(({ url, signal }) => [url, signal.aborted])).toEqual([[FIRST, true], [FIRST, false]]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(canDownload()).toBe(false);
    expect(sent).toHaveLength(2);
  });

  it('wait as long as the browser does on a page nobody is signed in to', async () => {
    server(() => 60);
    const done = state().fetchPolicy();
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(sent).toHaveLength(1);
    expect(state().source).toBe('server');
  });
});

describe('a request from before a sign-in', () => {
  it("doesn't answer for the login that came meanwhile", async () => {
    state().setSignedIn(true);
    fetchMock.mockImplementation(() => Promise.reject(new TypeError('Failed to fetch')));
    await state().fetchPolicy();
    // A retry is on its way when this login ends and another one starts.
    server(() => 5);
    void state().fetchPolicy();
    state().setSignedIn(false);
    server(() => 1, { ...DEFAULT_POLICY, organisation: { devices: { noDownloads: true } } });
    state().setSignedIn(true);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sent.map(({ signal }) => signal.aborted)).toEqual([true, false]);
    expect(canDownload()).toBe(false);
  });

  it('is replaced in Lite, where it would wait without a limit', async () => {
    vi.stubEnv('NEXT_PUBLIC_BULWARK_LITE', '1');
    vi.resetModules();
    try {
      const { usePolicyStore: lite } = await import('@/stores/policy-store');
      server(() => Infinity);
      void lite.getState().fetchPolicy();
      await vi.advanceTimersByTimeAsync(2_000);
      lite.getState().setSignedIn(true);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(lite.getState().missing).toBe(true);
      expect(open()).toHaveLength(1);
      server(() => 0);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(lite.getState()).toMatchObject({ source: 'server', missing: false });
      lite.getState().setSignedIn(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
