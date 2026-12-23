import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (importOriginal) => ({ ...(await importOriginal<object>()), apiFetch: fetchMock }));

import { DEFAULT_POLICY } from '@/lib/admin/types';
import { usePolicyStore } from '@/stores/policy-store';

// An instance may keep /api/admin to its management network at the reverse
// proxy. Its users still get the organisation's policy, from /api/policy.

const POLICY = { ...DEFAULT_POLICY, organisation: { devices: { noPrint: true } } };
const answer = () => Response.json(POLICY);
const state = () => usePolicyStore.getState();
const asked = () => fetchMock.mock.calls.map(([url]) => url);

function serve(admin: () => Response | Promise<Response>, second: () => Response | Promise<Response> = answer) {
  fetchMock.mockImplementation(async (url: string) => (url === '/api/admin/policy' ? admin() : second()));
}

beforeEach(() => {
  localStorage.clear();
  fetchMock.mockReset();
  usePolicyStore.setState({ policy: { ...DEFAULT_POLICY }, rawPolicy: { ...DEFAULT_POLICY }, loaded: false, fetching: false, source: 'none', partial: false, missing: false, remembered: false });
  state().setSignedIn(true);
});

afterEach(() => {
  state().setSignedIn(false);
  vi.restoreAllMocks();
});

describe('a policy the reverse proxy keeps from users', () => {
  it.each([
    ['refuses', () => new Response('Forbidden', { status: 403 })],
    ["says isn't there", () => new Response('Not found', { status: 404 })],
    ['answers with a sign-in page', () => new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } })],
    ['drops the connection', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('comes from the second address when the proxy %s', async (_, admin) => {
    serve(admin);
    await state().fetchPolicy();
    expect(asked()).toEqual(['/api/admin/policy', '/api/policy']);
    expect(state()).toMatchObject({ source: 'server', missing: false });
    expect(state().policy.organisation?.devices.noPrint).toBe(true);
  });

  it('is asked for once where the admin address answers', async () => {
    serve(answer);
    await state().fetchPolicy();
    expect(asked()).toEqual(['/api/admin/policy']);
    expect(state().source).toBe('server');
  });

  it("isn't asked for again when the server itself fails, or without a network", async () => {
    serve(() => new Response('unavailable', { status: 503 }));
    await state().fetchPolicy();
    expect(asked()).toEqual(['/api/admin/policy']);

    fetchMock.mockClear();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    serve(() => Promise.reject(new TypeError('Failed to fetch')));
    await state().fetchPolicy();
    expect(asked()).toEqual(['/api/admin/policy']);
    expect(state().missing).toBe(true);
  });

  it('is missing when neither address has it', async () => {
    const refused = () => new Response('Forbidden', { status: 403 });
    serve(refused, refused);
    await state().fetchPolicy();
    expect(state()).toMatchObject({ source: 'fallback', missing: true });
  });
});

describe('the second address', () => {
  it('is the same handler, and reads only', async () => {
    const [admin, second] = await Promise.all([import('@/app/api/admin/policy/route'), import('@/app/api/policy/route')]);
    expect(second.GET).toBe(admin.GET);
    expect(Object.keys(second)).toEqual(['GET']);
  });
});
