import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// One visit to /admin by an admin's mail login used to open two admin
// sessions and write two "admin.login" lines: the navigation rail and the
// admin pages' layout each signed in on their own.

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', () => ({ apiFetch }));

import { endAdminSession, resetStalwartSignInsForTests, signInAsStalwartAdmin } from '../stalwart-sign-in';

const answer = (body: Record<string, unknown>, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => {
  apiFetch.mockReset();
  resetStalwartSignInsForTests();
  vi.useRealTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('signing a mail login in to the admin dashboard', () => {
  it('sends one request for callers that ask at the same time', async () => {
    apiFetch.mockImplementation(async () => answer({ ok: true }));
    const results = await Promise.all([signInAsStalwartAdmin(1), signInAsStalwartAdmin(1), signInAsStalwartAdmin(1)]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch).toHaveBeenCalledWith('/api/admin/auth', expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ 'X-JMAP-Cookie-Slot': '1' }),
    }));
  });

  it('answers a caller that asks right after from the session just opened', async () => {
    apiFetch.mockImplementation(async () => answer({ ok: true }));
    await signInAsStalwartAdmin(0);
    await signInAsStalwartAdmin(0);
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it('signs in again once that moment has passed', async () => {
    vi.useFakeTimers();
    apiFetch.mockImplementation(async () => answer({ ok: true }));
    await signInAsStalwartAdmin(0);
    vi.setSystemTime(Date.now() + 6000);
    await signInAsStalwartAdmin(0);
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('keeps the logins apart', async () => {
    apiFetch.mockImplementation(async () => answer({ ok: true }));
    await Promise.all([signInAsStalwartAdmin(0), signInAsStalwartAdmin(1)]);
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('hands every caller the refusal and asks again the next time', async () => {
    apiFetch.mockImplementation(async () => answer({ error: 'Not a Stalwart admin' }, 403));
    const [a, b] = await Promise.all([signInAsStalwartAdmin(0), signInAsStalwartAdmin(0)]);
    expect(a).toEqual({ ok: false, status: 403, error: 'Not a Stalwart admin' });
    expect(b).toEqual(a);
    expect(apiFetch).toHaveBeenCalledTimes(1);
    await signInAsStalwartAdmin(0);
    expect(apiFetch).toHaveBeenCalledTimes(2);
  });

  it('asks again after a request that failed', async () => {
    apiFetch.mockRejectedValueOnce(new Error('offline'));
    await expect(signInAsStalwartAdmin(0)).rejects.toThrow('offline');
    apiFetch.mockImplementation(async () => answer({ ok: true }));
    expect((await signInAsStalwartAdmin(0)).ok).toBe(true);
  });

  it('opens a new session right after a sign-out', async () => {
    apiFetch.mockImplementation(async () => answer({ ok: true }));
    await signInAsStalwartAdmin(0);
    await endAdminSession();
    await signInAsStalwartAdmin(0);
    expect(apiFetch.mock.calls.map(([, init]) => init.method)).toEqual(['POST', 'DELETE', 'POST']);
  });
});
