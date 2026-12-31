/**
 * @vitest-environment node
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// GET /api/admin/session: whether this browser has an open admin session.
// A plugin asks through api.admin.hasSession(); the answer is yes or no and
// carries nothing about who the admin is or since when, and asking changes
// nothing.

const jar = new Map<string, string>();
const deleted: string[] = [];
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    set: (name: string, value: string) => { jar.set(name, value); },
    delete: (name: string) => { deleted.push(name); jar.delete(name); },
  }),
}));
vi.mock('@/lib/admin/audit', () => ({ auditLog: async () => {} }));

const COOKIE = 'admin_session';
let dir: string;

// The first import of the session code compiles it, which takes longer than a test's 5 s on a cold run.
vi.setConfig({ testTimeout: 30_000 });

beforeEach(() => {
  vi.resetModules();
  jar.clear();
  deleted.length = 0;
  dir = mkdtempSync(path.join(tmpdir(), 'bw-admin-open-'));
  vi.stubEnv('SESSION_SECRET', 'a'.repeat(64));
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
  vi.stubEnv('ADMIN_STATE_DIR', path.join(dir, 'state'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

/** Signs this browser in to the admin area and returns its cookie. */
async function signIn(): Promise<string> {
  const { setAdminSessionCookie } = await import('@/lib/admin/session');
  await setAdminSessionCookie(new Request('http://localhost/api/admin/auth', { method: 'POST' }));
  return jar.get(COOKIE)!;
}

/** What the route answers, as the browser gets it. */
async function ask(): Promise<{ status: number; body: unknown; cache: string | null }> {
  const { GET } = await import('@/app/api/admin/session/route');
  const res = await GET(new Request('http://localhost/api/admin/session'));
  return { status: res.status, body: await res.json(), cache: res.headers.get('cache-control') };
}

describe('GET /api/admin/session', () => {
  it('says no without an admin session cookie', async () => {
    expect(await ask()).toEqual({ status: 200, body: { open: false }, cache: 'no-store' });
  });

  it('says yes with one, and nothing about who or since when', async () => {
    await signIn();
    const res = await ask();
    // The whole body: a field more (a name, a time, the login's slot) would fail here.
    expect(res).toEqual({ status: 200, body: { open: true }, cache: 'no-store' });
  });

  it('says no for a cookie that is not a session', async () => {
    jar.set(COOKIE, 'not-a-token');
    expect((await ask()).body).toEqual({ open: false });
    const { createAdminDeviceToken } = await import('@/lib/admin/session');
    jar.set(COOKIE, createAdminDeviceToken());
    expect((await ask()).body).toEqual({ open: false });
  });

  it('says no once the session expired, and leaves the cookie alone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T10:00:00Z'));
    const token = await signIn();
    expect((await ask()).body).toEqual({ open: true });
    vi.setSystemTime(new Date('2027-01-06T10:00:00Z'));
    expect((await ask()).body).toEqual({ open: false });
    // Asking is read-only: signing out is the admin area's job.
    expect(jar.get(COOKIE)).toBe(token);
    expect(deleted).toEqual([]);
  });

  it('says no after the admin signed out, also for a copy of the cookie', async () => {
    const token = await signIn();
    const { clearAdminSessionCookie } = await import('@/lib/admin/session');
    await clearAdminSessionCookie(new Request('https://webmail.example/api/admin/auth'));
    expect((await ask()).body).toEqual({ open: false });
    jar.set(COOKIE, token);
    expect((await ask()).body).toEqual({ open: false });
  });

  it('says no when the session secret is missing', async () => {
    await signIn();
    vi.stubEnv('SESSION_SECRET', '');
    vi.resetModules();
    expect((await ask()).body).toEqual({ open: false });
  });
});
