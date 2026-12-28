/**
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  IDP, MAIL, SSO_CONFIG, adminApi, adminStatus, apiRequest, basic, cookieJar, mailAdminRig, mailLogin, openDashboard, providerLogin, type Rig,
} from './helpers/mail-admin-rig';

// The admin group check shows a sign-in's token to the identity provider. Only
// a token that provider issued goes there, never the mail server's own tokens,
// passwords or API keys.

const jar = new Map<string, string>();
vi.mock('next/headers', () => ({ cookies: async () => cookieJar(jar), headers: async () => new Headers() }));
vi.setConfig({ testTimeout: 30_000 });

const BOSS = 'boss@example.org';
let rig: Rig;

const sentToProvider = () => rig.world.seen.filter((r) => r.url.startsWith(IDP) && r.auth).map((r) => r.auth);

beforeEach(async () => {
  rig = mailAdminRig(jar);
  rig.world.groups = ['admins'];
  await rig.configure(SSO_CONFIG);
});
afterEach(() => rig.end());

const accepts = (authHeader: string) => rig.world.accounts.set(authHeader, { name: BOSS });

describe('a sign-in through the provider', () => {
  it('is asked about, and its group opens the dashboard', async () => {
    accepts('Bearer at-1');
    await providerLogin(jar, 0, BOSS, 'at-1');
    expect(await openDashboard()).toBe(200);
    expect(sentToProvider()).toEqual(['Bearer at-1']);
  });

  it('is asked about when the provider issued no refresh token', async () => {
    accepts('Bearer at-1');
    const { writeProviderSignInCookies } = await import('@/lib/oauth/provider-sign-in-cookies');
    writeProviderSignInCookies(cookieJar(jar) as never, 0, { accessToken: 'at-1', idToken: 'h.p.s', serverId: null, signedInAt: Date.now(), remember: true }, '');
    await mailLogin(jar, 0, BOSS, 'Bearer at-1');
    expect(jar.has('jmap_rt')).toBe(false);
    expect(await openDashboard()).toBe(200);
  });

  it('is asked about with the token a renewal brought', async () => {
    accepts('Bearer at-2');
    await providerLogin(jar, 0, BOSS, 'at-1');
    await mailLogin(jar, 0, BOSS, 'Bearer at-2');
    expect(await openDashboard()).toBe(200);
    expect(sentToProvider()).toEqual(['Bearer at-2']);
  });

  it('is what the admin page\'s own lookup shows', async () => {
    accepts('Bearer at-1');
    await providerLogin(jar, 0, BOSS, 'at-1');
    const { setAdminSessionCookie } = await import('@/lib/admin/session');
    await setAdminSessionCookie();
    const { GET } = await import('@/app/api/admin/groups/route');
    expect(await (await GET(apiRequest('/api/admin/groups'))).json()).toMatchObject({ signedIn: true, groups: ['admins'] });
  });
});

describe('any other credential stays with the mail server', () => {
  const nothingSent = async () => {
    expect(await adminStatus()).toMatchObject({ stalwartAdmin: false });
    expect(await openDashboard()).toBe(403);
    expect(sentToProvider()).toEqual([]);
  };

  it('a token the mail server issued for a password and code', async () => {
    accepts('Bearer mail-at');
    const { writeSignInStamp } = await import('@/lib/auth/session-age');
    jar.set('jmap_rt', 'mail-rt');
    writeSignInStamp(cookieJar(jar) as never, 0, { signedInAt: Date.now(), refreshToken: 'mail-rt', serverId: null, passwordLogin: true });
    await mailLogin(jar, 0, BOSS, 'Bearer mail-at');
    await nothingSent();
  });

  it('an API key, also in a slot the provider signed in', async () => {
    const key = `Bearer API_${'a'.repeat(38)}`;
    accepts(key);
    await providerLogin(jar, 0, BOSS, 'at-1');
    await mailLogin(jar, 0, BOSS, key);
    await nothingSent();
  });

  it('a token the user pasted, also in a slot the provider signed in', async () => {
    accepts('Bearer pasted');
    await providerLogin(jar, 0, BOSS, 'at-1');
    const { encryptSession } = await import('@/lib/auth/crypto');
    jar.set('jmap_session', encryptSession(MAIL, BOSS, { token: 'pasted' }));
    await mailLogin(jar, 0, BOSS, 'Bearer pasted');
    await nothingSent();
  });

  it('a token of a sign-in to another server', async () => {
    accepts('Bearer at-1');
    const { writeProviderSignInCookies } = await import('@/lib/oauth/provider-sign-in-cookies');
    writeProviderSignInCookies(cookieJar(jar) as never, 0, { accessToken: 'at-1', refreshToken: 'rt', serverId: 'other', signedInAt: Date.now(), remember: true }, '');
    await mailLogin(jar, 0, BOSS, 'Bearer at-1');
    await nothingSent();
  });

  it('a password', async () => {
    accepts(basic(BOSS, 'pw'));
    await mailLogin(jar, 0, BOSS, basic(BOSS, 'pw'));
    await nothingSent();
  });
});

it('ends a group member\'s session once the same account signs in there by password', async () => {
  accepts('Bearer at-1');
  accepts(basic(BOSS, 'pw'));
  await providerLogin(jar, 0, BOSS, 'at-1');
  expect(await openDashboard()).toBe(200);
  await mailLogin(jar, 0, BOSS, basic(BOSS, 'pw'));
  expect(await adminApi()).toBe(401);
});

it('takes a password\'s token where the mail server is the provider', async () => {
  // Without an issuer of its own, sign-in runs at the mail server.
  const { oauthIssuerUrl: _issuer, ...own } = SSO_CONFIG;
  await rig.configure(own);
  accepts('Bearer mail-at');
  const { writeSignInStamp } = await import('@/lib/auth/session-age');
  jar.set('jmap_rt', 'mail-rt');
  writeSignInStamp(cookieJar(jar) as never, 0, { signedInAt: Date.now(), refreshToken: 'mail-rt', serverId: null, passwordLogin: true });
  const { isProviderToken } = await import('@/lib/oauth/provider-token');
  expect(isProviderToken(cookieJar(jar) as never, { slot: 0, serverUrl: MAIL, authHeader: 'Bearer mail-at' }, null)).toBe(true);
});
