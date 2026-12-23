/**
 * @vitest-environment node
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIL, World, basic, mailLogin } from './helpers/mail-admin-rig';

// Turning the admin password off (`adminPasswordLogin`) closes that way in
// for the sessions it opened too: otherwise whoever holds one keeps an
// unnamed session until it expires, and could turn the password back on.

const jar = new Map<string, string>();
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => { jar.set(name, value); },
    delete: (name: string) => { jar.delete(name); },
  }),
}));
vi.mock('@/lib/admin/audit', () => ({ auditLog: async () => {} }));

const COOKIE = 'admin_session';
const ALICE = basic('alice@example.com', 'pw');
/** A mail server alice signs in to, and the list that makes her an admin. */
const MAIL_ADMIN = { jmapServerUrl: MAIL, adminAccounts: [{ serverUrl: MAIL, account: 'alice@example.com' }] };
let dir: string;

async function configure(config: Record<string, unknown>) {
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify(config));
  const { configManager } = await import('@/lib/admin/config-manager');
  await configManager.load();
}

beforeEach(() => {
  vi.resetModules();
  jar.clear();
  dir = mkdtempSync(path.join(tmpdir(), 'bw-admin-password-off-'));
  vi.stubEnv('SESSION_SECRET', 'a'.repeat(64));
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
  vi.stubEnv('ADMIN_STATE_DIR', path.join(dir, 'state'));
  vi.stubEnv('ADMIN_PASSWORD_LOGIN', '');
  delete process.env.ADMIN_PASSWORD_LOGIN;
  const world = new World();
  world.accounts.set(ALICE, { name: 'alice@example.com' });
  vi.stubGlobal('fetch', world.fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const adminRequest = () => new Request('http://localhost/api/admin/config', {
  method: 'POST',
  headers: { 'sec-fetch-site': 'same-origin' },
});

async function openAdmin(opener: { slot?: number; name?: string; via?: 'superuser' | 'account_list' | 'group' } = {}): Promise<string> {
  const { setAdminSessionCookie } = await import('@/lib/admin/session');
  await setAdminSessionCookie(adminRequest(), opener);
  return jar.get(COOKIE)!;
}

async function opens(token: string): Promise<boolean> {
  const { requireAdminAuth } = await import('@/lib/admin/session');
  jar.set(COOKIE, token);
  return !('error' in await requireAdminAuth(adminRequest()));
}

describe('admin sessions and the admin password being turned off', () => {
  it('ends a session the password opened', async () => {
    await configure({});
    const token = await openAdmin();
    expect(await opens(token)).toBe(true);

    await configure({ adminPasswordLogin: false });
    expect(await opens(token)).toBe(false);
  });

  it('keeps a session a mail account opened', async () => {
    await configure({ ...MAIL_ADMIN, adminPasswordLogin: false });
    await mailLogin(jar, 0, 'alice@example.com', ALICE);
    const token = await openAdmin({ slot: 0, name: 'alice@example.com', via: 'account_list' });
    expect(await opens(token)).toBe(true);
  });

  it('keeps the password\'s sessions while ADMIN_PASSWORD_LOGIN=true is set in the environment', async () => {
    await configure({ adminPasswordLogin: false });
    process.env.ADMIN_PASSWORD_LOGIN = 'true';
    expect(await opens(await openAdmin())).toBe(true);
  });
});

describe('changing the admin password from a session a mail account opened', () => {
  it('keeps the session that account\'s, so it survives the password being off', async () => {
    vi.stubEnv('ADMIN_PASSWORD', 'old-password-1');
    await configure({ ...MAIL_ADMIN, adminPasswordLogin: false });
    await mailLogin(jar, 1, 'alice@example.com', ALICE);
    await (await import('@/lib/admin/password')).initAdminPassword();
    const before = await openAdmin({ slot: 1, name: 'alice@example.com', via: 'account_list' });
    jar.set(COOKIE, before);

    const { POST } = await import('@/app/api/admin/change-password/route');
    const { NextRequest } = await import('next/server');
    const res = await POST(new NextRequest('http://localhost/api/admin/change-password', {
      method: 'POST',
      headers: { 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' },
      body: JSON.stringify({ currentPassword: 'old-password-1', newPassword: 'new-password-2' }),
    }));
    expect(res.status).toBe(200);

    const after = jar.get(COOKIE)!;
    expect(after).not.toBe(before);
    const { verifyAdminSession } = await import('@/lib/admin/session');
    expect(verifyAdminSession(after)).toMatchObject({ slot: 1, name: 'alice@example.com', via: 'account_list' });
    expect(await opens(after)).toBe(true);
  });
});
