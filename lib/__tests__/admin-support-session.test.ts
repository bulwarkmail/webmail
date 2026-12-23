/**
 * @vitest-environment node
 */
import { createHmac, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  ADMIN_COOKIE, World, adminApi, adminStatus, apiRequest, auditLines, basic, cookieJar, mailAdminRig, mailLogin, openDashboard, type Rig,
} from './helpers/mail-admin-rig';

// A support session (an impersonation hand-off) opens one mailbox. It never
// opens the admin dashboard as that mailbox's owner, and an admin session
// doesn't live on across the hand-off or the way back.

const jar = new Map<string, string>();
vi.mock('next/headers', () => ({ cookies: async () => cookieJar(jar), headers: async () => new Headers() }));
vi.setConfig({ testTimeout: 30_000 });

const SECRET = 'j'.repeat(40);
const BOSS = 'boss@example.org';
const HELPER = 'helper@example.org';
const HELPER_LOGIN = basic(HELPER, 'pw');
let rig: Rig;

/** A mail server that also makes the app password a hand-off asks for. */
function withAppPasswords(world: World) {
  const answer = world.fetch;
  return async (input: unknown, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    const create = body?.methodCalls?.[0]?.[1]?.create;
    if (create) {
      world.accounts.set(basic(BOSS, 'support-secret'), { name: BOSS, superuser: true });
      return Response.json({ methodResponses: [['x:AppPassword/set', { created: { imp: { id: 'c1', secret: 'support-secret' } } }, '0']] });
    }
    return answer(input, init);
  };
}

beforeEach(async () => {
  rig = mailAdminRig(jar);
  vi.stubEnv('BULWARK_JWT_AUTH_SECRET', SECRET);
  vi.stubEnv('BULWARK_STALWART_MASTER_USER', 'master@example.org');
  vi.stubEnv('BULWARK_STALWART_MASTER_PASSWORD', 'master-password');
  rig.world.accounts.set(HELPER_LOGIN, { name: HELPER, superuser: true });
  rig.world.accounts.set(basic(`${BOSS}%master@example.org`, 'master-password'), { name: BOSS, superuser: true });
  vi.stubGlobal('fetch', withAppPasswords(rig.world));
  await rig.configure({});
  // The helper's own sign-in.
  const { encryptSession } = await import('@/lib/auth/crypto');
  jar.set('jmap_session', encryptSession('https://mail.example.org', HELPER, 'pw', Date.now(), HELPER, true));
  await mailLogin(jar, 0, HELPER, HELPER_LOGIN);
});
afterEach(() => rig.end());

async function handOff() {
  const now = Math.floor(Date.now() / 1000);
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const signed = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ iss: 'platform-api/webmail', iat: now, exp: now + 60, jti: randomUUID(), mailbox: BOSS })}`;
  const token = `${signed}.${createHmac('sha256', SECRET).update(signed).digest('base64url')}`;
  const { GET } = await import('@/app/api/auth/impersonate/route');
  expect((await GET(apiRequest(`/api/auth/impersonate?token=${token}`))).status).toBe(303);
}

async function returnToOwnAccount() {
  const { POST } = await import('@/app/api/auth/impersonate/return/route');
  expect((await POST(apiRequest('/api/auth/impersonate/return', 'POST'))).status).toBe(200);
}

it('does not open the dashboard as the mailbox\'s owner, and shows no way in', async () => {
  await handOff();
  expect(await adminStatus()).toMatchObject({ authenticated: false, stalwartAdmin: false, stalwartAutoLogin: false });
  expect(await openDashboard()).toBe(403);
  expect(jar.has(ADMIN_COOKIE)).toBe(false);
});

it('knows a support session by its credential, whichever cookies the browser keeps', async () => {
  await handOff();
  jar.delete('jmap_impersonation');
  jar.delete('jmap_session');
  expect(await openDashboard()).toBe(403);
  await mailLogin(jar, 3, BOSS, basic(BOSS, 'support-secret'));
  expect(await openDashboard(3)).toBe(403);
});

it('ends the admin session of the login the hand-off replaces, for copies of it too', async () => {
  expect(await openDashboard()).toBe(200);
  expect(await adminApi()).toBe(200);
  const token = jar.get(ADMIN_COOKIE)!;
  await handOff();
  expect(jar.has(ADMIN_COOKIE)).toBe(false);
  expect((await auditLines()).find((line) => line.action === 'admin.logout')).toMatchObject({ detail: { reason: 'support_session' }, actor: { name: HELPER } });

  await returnToOwnAccount();
  await mailLogin(jar, 0, HELPER, HELPER_LOGIN);
  jar.set(ADMIN_COOKIE, token);
  expect(await adminApi()).toBe(401);
});

it('ends an admin session tied to the support session with the way back', async () => {
  await handOff();
  const { setAdminSessionCookie } = await import('@/lib/admin/session');
  await setAdminSessionCookie(undefined, { slot: 0, name: BOSS, via: 'superuser' });
  await returnToOwnAccount();
  expect(jar.has(ADMIN_COOKIE)).toBe(false);
});

it('lets the helper open the dashboard with their own account after the way back', async () => {
  await handOff();
  await returnToOwnAccount();
  await mailLogin(jar, 0, HELPER, HELPER_LOGIN);
  expect(await openDashboard()).toBe(200);
  expect(await adminApi()).toBe(200);
});

it('keeps taking the admin password during a support session, and keeps that session after it', async () => {
  vi.stubEnv('ADMIN_PASSWORD', 'a-long-password-1');
  await (await import('@/lib/admin/password')).initAdminPassword();
  await handOff();
  const { POST } = await import('@/app/api/admin/auth/route');
  expect((await POST(apiRequest('/api/admin/auth', 'POST', { password: 'a-long-password-1' }))).status).toBe(200);
  expect(await adminApi()).toBe(200);
  await returnToOwnAccount();
  expect(await adminApi()).toBe(200);
});

it('leaves the mailbox owner\'s own sign-in an admin', async () => {
  await handOff();
  jar.clear();
  rig.world.accounts.set(basic(BOSS, 'own-pw'), { name: BOSS, superuser: true });
  await mailLogin(jar, 0, BOSS, basic(BOSS, 'own-pw'));
  expect(await openDashboard()).toBe(200);
});
