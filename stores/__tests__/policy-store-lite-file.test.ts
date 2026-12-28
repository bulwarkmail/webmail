import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (importOriginal) => ({ ...(await importOriginal<object>()), apiFetch: fetchMock }));

import { DEFAULT_POLICY } from '@/lib/admin/types';
import { POLICY_CACHE_KEY } from '@/stores/policy-store';

// Bulwark Lite without a policy.json. Not every host says so with a 404:
// Stalwart answers every file its bundle doesn't have with the app's page, and
// so do hosts set up for deep links; a bucket whose files can't be listed
// refuses. All of that means that nothing is set. Only a host that is out of
// reach or broken, or a file that can't be read, leaves the page without a word.

const PAGE = '<!doctype html><html><head></head><body>app</body></html>';
const NO_EXPORT = { ...DEFAULT_POLICY, organisation: { devices: { noExport: true } } };
const html = (status = 200) => new Response(PAGE, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });

type Store = typeof import('@/stores/policy-store').usePolicyStore;
let store: Store | null = null;

/** A page load of a signed-in user, with the host answering like this. */
async function load(target: string, answer: () => Response | Promise<Response>): Promise<Store> {
  store?.getState().setSignedIn(false);
  vi.stubEnv('NEXT_PUBLIC_BULWARK_LITE', '1');
  vi.stubEnv('NEXT_PUBLIC_LITE_TARGET', target);
  vi.resetModules();
  store = (await import('@/stores/policy-store')).usePolicyStore;
  store.getState().setSignedIn(true);
  fetchMock.mockImplementation(async () => answer());
  await store.getState().fetchPolicy();
  return store;
}
const devices = (from: Store) => from.getState().policy.organisation!.devices;
const fails = () => Promise.reject<Response>(new TypeError('Failed to fetch'));

beforeEach(() => {
  localStorage.clear();
  fetchMock.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  store?.getState().setSignedIn(false);
  store = null;
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(['static', 'stalwart'])('Lite (%s) without a policy.json', (target) => {
  it.each<[string, () => Response]>([
    ['a 404', () => new Response('not found', { status: 404 })],
    ['a 404 with a page', () => html(404)],
    ["the app's page", () => html()],
    ["the app's page under the file's type", () => new Response(`\n${PAGE}`, { headers: { 'Content-Type': 'application/json' } })],
    ['a refusal', () => new Response('<Error><Code>AccessDenied</Code></Error>', { status: 403 })],
  ])('has nothing set when the host answers with %s', async (_, answer) => {
    const lite = await load(target, answer);
    expect(lite.getState()).toMatchObject({ source: 'server', loaded: true, missing: false });
    expect(devices(lite).noDownloads).toBe(false);
    expect(lite.getState().isFeatureEnabled('pluginsEnabled')).toBe(false);

    // Remembered like a policy: a later visit without a connection goes by it.
    const later = await load(target, fails);
    expect(later.getState()).toMatchObject({ source: 'cache', missing: false });
    expect(devices(later).noDownloads).toBe(false);
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ['no connection', fails],
    ['a server error', () => new Response('bad gateway', { status: 502 })],
    ['a server error with a page', () => html(503)],
    ['a file that is not JSON', () => new Response('{"features":{},}', { headers: { 'Content-Type': 'application/json' } })],
  ])('holds to the strict values on %s', async (_, answer) => {
    const lite = await load(target, answer);
    expect(lite.getState()).toMatchObject({ source: 'fallback', missing: true });
    expect(devices(lite).noDownloads).toBe(true);
    expect(localStorage.getItem(POLICY_CACHE_KEY)).toBeNull();
  });

  it('comes out of the strict values when the host turns out to have no file', async () => {
    const lite = await load(target, fails);
    expect(lite.getState().missing).toBe(true);
    fetchMock.mockImplementation(async () => html());
    await lite.getState().fetchPolicy();
    expect(lite.getState()).toMatchObject({ source: 'server', missing: false });
    expect(devices(lite).noDownloads).toBe(false);
  });

  it('applies the same file again after it was missing for a moment', async () => {
    const lite = await load(target, () => Response.json(NO_EXPORT));
    fetchMock.mockImplementation(async () => new Response('not found', { status: 404 }));
    await lite.getState().fetchPolicy();
    expect(devices(lite).noExport).toBe(false);

    fetchMock.mockImplementation(async () => Response.json(NO_EXPORT));
    await lite.getState().fetchPolicy();
    expect(devices(lite).noExport).toBe(true);
    expect(JSON.parse(localStorage.getItem(POLICY_CACHE_KEY)!)).toMatchObject(NO_EXPORT);
  });

  it('keeps a policy it has when a page comes instead, as behind a captive portal', async () => {
    const lite = await load(target, () => Response.json(NO_EXPORT));
    const kept = localStorage.getItem(POLICY_CACHE_KEY);
    fetchMock.mockImplementation(async () => html());
    await lite.getState().fetchPolicy();
    expect(devices(lite).noExport).toBe(true);

    const later = await load(target, () => html());
    expect(later.getState()).toMatchObject({ source: 'cache', missing: false });
    expect(devices(later).noExport).toBe(true);
    expect(localStorage.getItem(POLICY_CACHE_KEY)).toBe(kept);
  });
});

it('Lite tells the admin about a policy.json that is not JSON', async () => {
  await load('static', () => new Response('{"features":{},}'));
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('policy.json is not valid JSON'), expect.any(SyntaxError));
});
