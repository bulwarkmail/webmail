/**
 * @vitest-environment node
 */
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ADMIN_COOKIE, MAIL, SSO_CONFIG, IDP, adminApi, adminStatus, apiRequest, auditLines, basic, cookieJar, mailAdminRig, mailLogin, openDashboard, providerLogin, type Rig,
} from './helpers/mail-admin-rig';

// An admin session a mail account opened lasts only while that account would
// still be let in. The settings count at once; the mail server and the
// identity provider are asked again about once a minute, and while they give
// no answer the session goes on.

const jar = new Map<string, string>();
vi.mock('next/headers', () => ({ cookies: async () => cookieJar(jar), headers: async () => new Headers() }));
vi.setConfig({ testTimeout: 30_000 });

const BOSS = 'boss@example.org';
const PASSWORD = basic(BOSS, 'pw');
const LISTED = { adminAccounts: [{ serverUrl: MAIL, account: BOSS }] };
let rig: Rig;

const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

beforeEach(() => {
  rig = mailAdminRig(jar);
  vi.useFakeTimers({ toFake: ['Date'] });
  rig.world.accounts.set(PASSWORD, { name: BOSS });
});
afterEach(() => rig.end());

async function listedBoss() {
  await rig.configure(LISTED);
  await mailLogin(jar, 0, BOSS, PASSWORD);
  expect(await openDashboard()).toBe(200);
  expect(await adminApi()).toBe(200);
}

async function superuserBoss() {
  rig.world.accounts.set(PASSWORD, { name: BOSS, superuser: true });
  await rig.configure({});
  await mailLogin(jar, 0, BOSS, PASSWORD);
  expect(await openDashboard()).toBe(200);
  expect(await adminApi()).toBe(200);
}

async function groupBoss() {
  rig.world.accounts.set('Bearer at-1', { name: BOSS });
  rig.world.groups = ['admins'];
  await rig.configure(SSO_CONFIG);
  await providerLogin(jar, 0, BOSS, 'at-1');
  expect(await openDashboard()).toBe(200);
  expect(await adminApi()).toBe(200);
}

describe('what the settings say counts at once', () => {
  it('ends the session of an account taken off the list, and of any copy of its cookie', async () => {
    await listedBoss();
    const token = jar.get(ADMIN_COOKIE)!;
    await rig.configure({ adminAccounts: [] });
    expect(await adminApi()).toBe(401);
    expect(jar.has(ADMIN_COOKIE)).toBe(false);

    // Listed again: the ended session stays ended.
    await rig.configure(LISTED);
    jar.set(ADMIN_COOKIE, token);
    expect(await adminApi()).toBe(401);
  });

  it('writes one line for the ended session, by the account it belonged to', async () => {
    await listedBoss();
    await rig.configure({ adminAccounts: [] });
    const token = jar.get(ADMIN_COOKIE)!;
    await Promise.all([adminApi(), adminApi(), adminApi()]);
    jar.set(ADMIN_COOKIE, token);
    await adminApi();
    expect((await auditLines()).filter((line) => line.action === 'admin.logout')).toMatchObject([
      { detail: { reason: 'no_longer_admin' }, actor: { via: 'account_list', name: BOSS }, ip: '198.51.100.7' },
    ]);
  });

  it.each(['password', 'off'])('ends it when mail accounts stop opening the dashboard (%s)', async (mode) => {
    await listedBoss();
    await rig.configure({ ...LISTED, stalwartAdminAccess: mode });
    expect(await adminApi()).toBe(401);
  });

  it('ends it when users may sign in to servers they type', async () => {
    await listedBoss();
    await rig.configure({ ...LISTED, allowCustomJmapEndpoint: true });
    expect(await adminApi()).toBe(401);
  });

  it('ends a group member\'s session when the group is no longer an admin group', async () => {
    await groupBoss();
    await rig.configure({ ...SSO_CONFIG, adminGroups: ['others'] });
    expect(await adminApi()).toBe(401);
  });

  it('keeps it through a change to other settings, and while another rule lets the account in', async () => {
    await superuserBoss();
    await rig.configure({ ...LISTED, appName: 'Mail' });
    expect(await adminApi()).toBe(200);
  });

  it('counts while the mail server is down too', async () => {
    await listedBoss();
    rig.world.mail = 'down';
    later(61_000);
    expect(await adminApi()).toBe(200);
    await rig.configure({ adminAccounts: [] });
    expect(await adminApi()).toBe(401);
  });
});

describe('what the mail server and the provider say counts within a minute', () => {
  it('ends the session of a superuser who is none any more', async () => {
    await superuserBoss();
    rig.world.accounts.set(PASSWORD, { name: BOSS });
    expect(await adminApi()).toBe(200);
    later(61_000);
    expect(await adminApi()).toBe(401);
  });

  it('ends the session of an account that was deleted', async () => {
    await superuserBoss();
    rig.world.accounts.clear();
    later(61_000);
    expect(await adminApi()).toBe(401);
  });

  it('ends it when another route saw the password refused first', async () => {
    await superuserBoss();
    rig.world.accounts.clear();
    later(61_000);
    const { recordStoredCredentialStatus } = await import('@/lib/stalwart/stored-credential-budget');
    await recordStoredCredentialStatus(PASSWORD, 401);
    expect(await adminApi()).toBe(401);
  });

  it('ends the session of someone taken out of the group', async () => {
    await groupBoss();
    rig.world.groups = ['staff'];
    expect(await adminApi()).toBe(200);
    later(61_000);
    expect(await adminApi()).toBe(401);
  });

  it('opens no session for an account deleted a moment ago', async () => {
    await superuserBoss();
    jar.delete(ADMIN_COOKIE);
    rig.world.accounts.clear();
    expect(await openDashboard()).toBe(403);
  });

  it('asks about once a minute, however many requests the dashboard makes, and names the client', async () => {
    await superuserBoss();
    later(61_000);
    rig.world.seen.length = 0;
    for (let i = 0; i < 5; i++) await Promise.all([adminApi(), adminApi(), adminStatus()]);
    expect(rig.world.asked(`${MAIL}/.well-known/jmap`)).toBe(1);
    expect(rig.world.seen.every((r) => r.xff === '198.51.100.7')).toBe(true);
  });
});

describe('an outage signs nobody out', () => {
  it.each(['down', 500, 503, 429] as const)('keeps a superuser\'s session while the mail server is %s', async (state) => {
    await superuserBoss();
    rig.world.mail = state;
    for (let i = 0; i < 5; i++) {
      later(61_000);
      expect(await adminApi()).toBe(200);
    }
    // The status answer says what the API does, also without an admin password.
    expect(await adminStatus()).toMatchObject({ authenticated: true, signedInAs: BOSS, signedInSlot: 0 });
  });

  it('does not hold a request up for long when the mail server does not answer', async () => {
    await superuserBoss();
    rig.world.mail = 'silent';
    later(61_000);
    const started = performance.now();
    expect(await adminApi()).toBe(200);
    expect(performance.now() - started).toBeLessThan(6000);
  });

  it('keeps a group member\'s session while the provider is down or refuses the token', async () => {
    await groupBoss();
    rig.world.provider = 'down';
    later(61_000);
    expect(await adminApi()).toBe(200);
    rig.world.provider = 'up';
    rig.world.groups = null;
    later(61_000);
    expect(await adminApi()).toBe(200);
    await rig.configure({ ...SSO_CONFIG, adminGroups: ['others'] });
    expect(await adminApi()).toBe(401);
  });

  it('keeps it while an access token has run out and the page has not renewed it yet', async () => {
    await groupBoss();
    rig.world.accounts.clear();
    later(61_000);
    expect(await adminApi()).toBe(200);

    rig.world.accounts.set('Bearer at-2', { name: BOSS });
    await providerLogin(jar, 0, BOSS, 'at-2');
    expect(await adminApi()).toBe(200);
  });

  it('ends it when a refused token is not renewed in time', async () => {
    await groupBoss();
    rig.world.accounts.clear();
    later(61_000);
    expect(await adminApi()).toBe(200);
    later(6 * 60_000);
    jar.set('jmap_rt', 'made-up');
    expect(await adminApi()).toBe(401);
  });

  it('does not give the time anew for a login of the same account that is no admin any more', async () => {
    rig.world.accounts.set('Bearer at-1', { name: BOSS, superuser: true });
    await rig.configure({});
    await mailLogin(jar, 0, BOSS, 'Bearer at-1');
    expect(await openDashboard()).toBe(200);
    jar.set('jmap_rt', 'made-up');
    const ended = jar.get('jmap_stalwart_ctx')!;
    rig.world.accounts.clear();
    rig.world.accounts.set('Bearer at-2', { name: BOSS });
    await mailLogin(jar, 0, BOSS, 'Bearer at-2');
    const plain = jar.get('jmap_stalwart_ctx')!;
    const { GET } = await import('@/app/api/admin/session/route');

    later(61_000);
    expect(await (jar.set('jmap_stalwart_ctx', ended), adminApi())).toBe(200);
    later(4 * 60_000);
    jar.set('jmap_stalwart_ctx', plain);
    expect(await (await GET(apiRequest('/api/admin/session'))).json()).toEqual({ open: false });
    later(4 * 60_000);
    jar.set('jmap_stalwart_ctx', ended);
    expect(await adminApi()).toBe(401);
  });

  it('ends it when the check is held back by the limit on refused passwords for longer than that', async () => {
    await superuserBoss();
    rig.world.accounts.set(PASSWORD, { name: BOSS });
    const { acquireStoredCredential } = await import('@/lib/stalwart/stored-credential-budget');
    const refuseOthers = async (round: number) => {
      for (let i = 0; i < 20; i++) (await acquireStoredCredential(basic(`other-${round}-${i}@example.org`, 'pw')))?.answered(401);
    };

    later(16 * 60_000);
    await refuseOthers(1);
    expect(await adminApi()).toBe(200);
    later(16 * 60_000);
    await refuseOthers(2);
    expect(await adminApi()).toBe(401);
  });

  it('keeps it when the page renewed the token and the mail server is down for a moment', async () => {
    await groupBoss();
    rig.world.accounts.clear();
    later(61_000);
    expect(await adminApi()).toBe(200);

    rig.world.accounts.set('Bearer at-2', { name: BOSS });
    await providerLogin(jar, 0, BOSS, 'at-2');
    rig.world.accounts.clear();
    rig.world.mail = 'down';
    later(6 * 60_000);
    expect(await adminApi()).toBe(200);
  });

  it('ends it when a token with nothing to renew it is refused', async () => {
    rig.world.accounts.set('Bearer pasted', { name: BOSS, superuser: true });
    await rig.configure({});
    await mailLogin(jar, 0, BOSS, 'Bearer pasted');
    expect(await openDashboard()).toBe(200);
    rig.world.accounts.clear();
    later(61_000);
    expect(await adminApi()).toBe(401);
  });
});

describe('the session belongs to the login in its slot', () => {
  it('ends when another account signs in there', async () => {
    await superuserBoss();
    const other = basic('user@example.org', 'pw');
    rig.world.accounts.set(other, { name: 'user@example.org' });
    await mailLogin(jar, 0, 'user@example.org', other);
    expect(await adminApi()).toBe(401);
  });

  it('ends even when the other account is an admin of its own, or the mail server is down', async () => {
    await superuserBoss();
    const token = jar.get(ADMIN_COOKIE)!;
    const other = basic('chief@example.org', 'pw');
    rig.world.accounts.set(other, { name: 'chief@example.org', superuser: true });
    await mailLogin(jar, 0, 'chief@example.org', other);
    rig.world.mail = 'down';
    expect(await adminApi()).toBe(401);
    rig.world.mail = 'up';
    jar.set(ADMIN_COOKIE, token);
    expect(await adminApi()).toBe(401);
  });

  it('ends when the slot is empty', async () => {
    await superuserBoss();
    jar.delete('jmap_stalwart_ctx');
    expect(await adminApi()).toBe(401);
  });

  it('ends when the login has reached the maximum session length', async () => {
    vi.stubEnv('ADMIN_SESSION_TTL', '86400');
    writeFileSync(path.join(rig.dir, 'policy.json'), JSON.stringify({ organisation: { session: { maxHours: 2 } } }));
    await superuserBoss();
    later(60 * 60_000);
    expect(await adminApi()).toBe(200);
    later(61 * 60_000);
    expect(await adminApi()).toBe(401);
  });

  it('goes on when the same account signs in there again with another password', async () => {
    await superuserBoss();
    const renewed = basic(BOSS, 'new-pw');
    rig.world.accounts.set(renewed, { name: BOSS, superuser: true });
    await mailLogin(jar, 0, BOSS, renewed);
    expect(await adminApi()).toBe(200);
  });

  it('takes a session that says less about its login by what it does say', async () => {
    await superuserBoss();
    const { setAdminSessionCookie } = await import('@/lib/admin/session');
    await setAdminSessionCookie(undefined, { slot: 0 });
    expect(await adminApi()).toBe(200);
    rig.world.accounts.set(PASSWORD, { name: BOSS });
    later(61_000);
    expect(await adminApi()).toBe(401);
  });
});

describe('a session opened with the admin password', () => {
  it('goes on whatever mail accounts may do, and asks nobody', async () => {
    vi.stubEnv('ADMIN_PASSWORD', 'a-long-password-1');
    await rig.configure({ stalwartAdminAccess: 'off' });
    const { setAdminSessionCookie } = await import('@/lib/admin/session');
    await setAdminSessionCookie();
    rig.world.mail = 'down';
    expect(await adminApi()).toBe(200);
    expect(rig.world.seen.filter((r) => !r.url.startsWith(IDP))).toEqual([]);
  });
});

describe('settings that would shut out the admin who changes them', () => {
  const change = async (updates: Record<string, unknown>) => {
    const { PATCH } = await import('@/app/api/admin/config/route');
    const res = await PATCH(apiRequest('/api/admin/config', 'PATCH', updates));
    return { status: res.status, body: await res.json() };
  };

  it('are refused while no admin password could undo them', async () => {
    await superuserBoss();
    expect(await change({ jmapServerUrl: 'https://mial.example.org' })).toMatchObject({ status: 400, body: { error: expect.stringContaining('lock yourself out') } });
    expect((await change({ allowCustomJmapEndpoint: true })).status).toBe(400);
    expect(await adminApi()).toBe(200);
    expect((await change({ jmapServerUrl: `${MAIL}/`, appName: 'Mail' })).status).toBe(200);
    expect(await adminApi()).toBe(200);
  });

  it('go through with an admin password, and the next request says why the session ended', async () => {
    vi.stubEnv('ADMIN_PASSWORD', 'a-long-password-1');
    await (await import('@/lib/admin/password')).initAdminPassword();
    await superuserBoss();
    expect((await change({ allowCustomJmapEndpoint: true })).status).toBe(200);
    const after = await change({ appName: 'Mail' });
    expect(after).toMatchObject({ status: 401, body: { error: expect.stringContaining('admin any more') } });
  });
});

describe('the mail proxy as the main server', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('makes nobody an admin by its superuser answer, only the listed accounts', async () => {
    vi.stubEnv('LEGACY_PROXY_URL', 'http://proxy.internal:8080');
    rig.world.accounts.set(PASSWORD, { name: BOSS, superuser: true });
    await rig.configure({ jmapInternalServerUrl: 'http://proxy.internal:8080' });
    await mailLogin(jar, 0, BOSS, PASSWORD);
    expect(await openDashboard()).toBe(403);
    await rig.configure({ jmapInternalServerUrl: 'http://proxy.internal:8080', ...LISTED });
    expect(await openDashboard()).toBe(200);
  });
});
