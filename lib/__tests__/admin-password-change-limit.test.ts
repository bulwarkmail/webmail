/**
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_COOKIE, apiRequest, auditLines, basic, cookieJar, mailAdminRig, mailLogin, openDashboard, type Rig } from './helpers/mail-admin-rig';

// Changing the admin password asks for the current one. Someone who is in
// the dashboard without knowing it (a mail account, an open browser) gets as
// many tries as the sign-in page gives.

const jar = new Map<string, string>();
vi.mock('next/headers', () => ({ cookies: async () => cookieJar(jar), headers: async () => new Headers() }));
vi.setConfig({ testTimeout: 30_000 });

const PASSWORD = 'first-password-1';
const BOSS = 'boss@example.org';
let rig: Rig;

beforeEach(async () => {
  rig = mailAdminRig(jar);
  vi.stubEnv('ADMIN_PASSWORD', PASSWORD);
  (await import('@/lib/shared-store/local')).resetLocalStoreForTests();
  await rig.configure({});
  await (await import('@/lib/admin/password')).initAdminPassword();
});
afterEach(() => rig.end());

async function change(currentPassword: string, newPassword = 'second-password-2', address = '198.51.100.7') {
  const { POST } = await import('@/app/api/admin/change-password/route');
  return POST(apiRequest('/api/admin/change-password', 'POST', { currentPassword, newPassword }, { 'x-forwarded-for': address }));
}

async function signIn(password: string) {
  const { POST } = await import('@/app/api/admin/auth/route');
  return (await POST(apiRequest('/api/admin/auth', 'POST', { password }))).status;
}

async function mailAdmin() {
  rig.world.accounts.set(basic(BOSS, 'pw'), { name: BOSS, superuser: true });
  await mailLogin(jar, 0, BOSS, basic(BOSS, 'pw'));
  expect(await openDashboard()).toBe(200);
}

describe('changing the admin password', () => {
  it('takes five wrong passwords, then waits, and logs each with who tried', async () => {
    await mailAdmin();
    const statuses: number[] = [];
    for (let i = 0; i < 8; i++) statuses.push((await change(`guess-${i}`)).status);
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429, 429, 429]);
    const refused = await change(PASSWORD);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);

    const lines = (await auditLines()).filter((line) => line.action === 'admin.change-password_failed');
    expect(lines.map((line) => line.detail.reason)).toEqual(['rate_limit', ...Array(5).fill('wrong_password')]);
    expect(lines[1]).toMatchObject({ outcome: 'failure', actor: { via: 'superuser', name: BOSS } });
    expect(JSON.stringify(lines)).not.toContain('guess-');
  });

  it('gives the same admin no more tries from other addresses, browsers or a new session', async () => {
    await mailAdmin();
    for (let i = 0; i < 5; i++) {
      jar.delete('admin_device');
      expect((await change(`guess-${i}`, undefined, `203.0.113.${i}`)).status).toBe(401);
    }
    jar.delete(ADMIN_COOKIE);
    jar.delete('admin_device');
    expect(await openDashboard()).toBe(200);
    expect((await change('guess-6', undefined, '203.0.113.99')).status).toBe(429);
  });

  it('changes it on the right one, which costs no try', async () => {
    expect(await signIn(PASSWORD)).toBe(200);
    let current = PASSWORD;
    for (let i = 0; i < 7; i++) {
      const next = `next-password-${i}`;
      expect((await change(current, next)).status).toBe(200);
      current = next;
    }
    expect(await signIn(current)).toBe(200);
  });

  it('works for an admin while strangers use up the sign-in tries of everyone', async () => {
    expect(await signIn(PASSWORD)).toBe(200);
    const { checkRateLimit } = await import('@/lib/admin/rate-limit');
    for (let i = 0; i < 60; i++) await checkRateLimit(`192.0.2.${i}`);
    expect((await change(PASSWORD)).status).toBe(200);
  });
});
