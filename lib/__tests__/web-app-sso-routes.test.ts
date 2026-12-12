// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createHash } from 'crypto';

vi.mock('@/lib/auth/session-secret', () => ({
  getSessionSecret: () => 's'.repeat(64),
  hasSessionSecret: () => true,
}));
vi.mock('@/lib/logger', () => ({
  logger: { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} },
}));

type Jar = Map<string, string>;
const jars = { app: new Map() as Jar, safari: new Map() as Jar };
let current: Jar = jars.app;
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (current.has(name) ? { name, value: current.get(name)! } : undefined),
    set: (name: string, value: string) => { current.set(name, value); },
    delete: (arg: string | { name: string }) => { current.delete(typeof arg === 'string' ? arg : arg.name); },
    getAll: () => [...current].map(([name, value]) => ({ name, value })),
  }),
}));

vi.mock('@/lib/admin/config-manager', () => ({
  configManager: { ensureLoaded: async () => {}, get: (_key: string, fallback?: unknown) => fallback },
}));

const exchangeCodeForTokens = vi.fn();
vi.mock('@/lib/oauth/token-exchange', () => ({
  exchangeCodeForTokens: (...args: unknown[]) => exchangeCodeForTokens(...args),
  getRequiredConfig: () => ({ clientId: 'webmail', serverUrl: 'https://mail.example.org', discoveryUrl: 'https://idp.example.net' }),
  getDiscoveryValidator: () => undefined,
  getTokenEndpoint: async () => 'https://idp.example.net/token',
  hasClientSecret: () => false,
}));
vi.mock('@/lib/oauth/discovery', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/oauth/discovery')>()),
  discoverOAuth: async () => ({
    issuer: 'https://idp.example.net',
    authorization_endpoint: 'https://idp.example.net/authorize',
    token_endpoint: 'https://idp.example.net/token',
  }),
}));

import { POST as start } from '@/app/api/auth/sso/start/route';
import { POST as complete } from '@/app/api/auth/sso/complete/route';
import { POST as redeem } from '@/app/api/auth/handoff/web-app/route';
import { setStoreForTests } from '@/lib/shared-store';
import { WEB_APP_STARTS_PER_CLIENT } from '@/lib/auth/web-app-handoff';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';
import { switchableSharedStore } from './helpers/shared-store-down';

const ORIGIN = 'https://webmail.example';
const verifier = 'a'.repeat(43);
const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url');

let client = 0;

async function call(route: (request: NextRequest) => Promise<Response>, path: string, jar: Jar, body: Record<string, unknown>) {
  current = jar;
  const res = await route(new NextRequest(`${ORIGIN}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN, 'sec-fetch-site': 'same-origin', 'x-forwarded-for': `198.51.100.${client}` },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() };
}

const startInApp = (extra: Record<string, unknown> = {}) => call(start, '/api/auth/sso/start', jars.app, {
  redirect_uri: `${ORIGIN}/en/auth/callback`,
  locale: 'en',
  web_app_code_challenge: challenge,
  ...extra,
});

const completeInSafari = (state: string) => call(complete, '/api/auth/sso/complete', jars.safari, { code: 'provider-code', state });

const redeemInApp = (body: Record<string, unknown>) => call(redeem, '/api/auth/handoff/web-app', jars.app, body);

async function signedInInSafari() {
  const started = await startInApp();
  const completed = await completeInSafari(started.body.state);
  return { state: started.body.state as string, code: completed.body.web_app_code as string, completed };
}

beforeEach(() => {
  client += 1;
  jars.app.clear();
  jars.safari.clear();
  resetLocalStoreForTests();
  setStoreForTests(null);
  exchangeCodeForTokens.mockReset().mockResolvedValue({ access_token: 'at', refresh_token: 'refresh-1', id_token: 'idt', expires_in: 3600 });
});

describe('SSO from an installed web app with its own cookies', () => {
  it('signs the installed app in, not the browser the provider opened in', async () => {
    const { state, code, completed } = await signedInInSafari();
    expect(completed.status).toBe(200);
    expect(code).toMatch(/^[0-9]{6}$/);
    expect(jars.safari.has('jmap_rt')).toBe(false);

    const redeemed = await redeemInApp({ state, code, code_verifier: verifier });
    expect(redeemed.status).toBe(200);
    expect(redeemed.body).toMatchObject({ server_url: 'https://mail.example.org', access_token: 'at', remember: true });
    expect(redeemed.body.refresh_token).toBeUndefined();
    expect(jars.app.get('jmap_rt')).toBe('refresh-1');
  });

  it('keeps the provider\'s secret out of the app\'s cookies and the browser\'s', async () => {
    const started = await startInApp();
    expect(started.status).toBe(200);
    expect(started.body.state.startsWith('wa.')).toBe(true);
    expect(new URL(started.body.authorize_url).searchParams.get('state')).toBe(started.body.state);
    expect(jars.app.has('sso_pending')).toBe(false);
  });

  it('leaves a sign-in the browser started itself as it was', async () => {
    jars.safari.set('sso_pending', 'its-own');
    await signedInInSafari();
    expect(jars.safari.get('sso_pending')).toBe('its-own');
  });

  it('writes the sign-in to the slot the app asks for', async () => {
    const { state, code } = await signedInInSafari();
    jars.app.set('jmap_rt', 'first-account');
    await redeemInApp({ state, code, code_verifier: verifier, slot: 2 });
    expect(jars.app.get('jmap_rt_2')).toBe('refresh-1');
    expect(jars.app.get('jmap_rt')).toBe('first-account');
  });

  it('keeps the choice not to be remembered from when the app started', async () => {
    const started = await startInApp({ remember: false });
    const completed = await completeInSafari(started.body.state);
    const redeemed = await redeemInApp({ state: started.body.state, code: completed.body.web_app_code, code_verifier: verifier });
    expect(redeemed.body.remember).toBe(false);
  });

  it('gives a stranger who started the sign-in nothing without the code on the user\'s screen', async () => {
    const { state, code } = await signedInInSafari();
    const guess = code === '000000' ? '000001' : '000000';
    const refused = await redeemInApp({ state, code: guess, code_verifier: verifier });
    expect(refused.status).toBe(400);
    expect(refused.body).toEqual({ error: 'wrong_code', tries_left: 2 });
    expect(jars.app.has('jmap_rt')).toBe(false);
  });

  it('gives the code nothing without the app\'s verifier', async () => {
    const { state, code } = await signedInInSafari();
    const refused = await redeemInApp({ state, code, code_verifier: 'b'.repeat(43) });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe('invalid_verifier');
    expect((await redeemInApp({ state, code, code_verifier: verifier })).status).toBe(200);
  });

  it('says so while the browser hasn\'t finished at the provider', async () => {
    const started = await startInApp();
    const early = await redeemInApp({ state: started.body.state, code: '123456', code_verifier: verifier });
    expect(early.status).toBe(409);
    expect(early.body.error).toBe('not_ready');
  });

  it('works once', async () => {
    const { state, code } = await signedInInSafari();
    expect((await redeemInApp({ state, code, code_verifier: verifier })).status).toBe(200);
    jars.app.clear();
    const again = await redeemInApp({ state, code, code_verifier: verifier });
    expect(again.status).toBe(400);
    expect(again.body.error).toBe('invalid_code');
    expect(jars.app.has('jmap_rt')).toBe(false);
  });

  it('spends the provider\'s answer once', async () => {
    const { state } = await signedInInSafari();
    const replay = await completeInSafari(state);
    expect(replay.status).toBe(400);
    expect(exchangeCodeForTokens).toHaveBeenCalledOnce();
  });

  it('refuses a malformed challenge instead of falling back to the cookie', async () => {
    const started = await startInApp({ web_app_code_challenge: 'short' });
    expect(started.status).toBe(400);
    expect(jars.app.has('sso_pending')).toBe(false);
  });

  it('is not mixed with the phone app\'s hand-off or a pairing step-up', async () => {
    expect((await startInApp({ mobile_redirect_uri: 'bulwarkmobile://auth/callback', mobile_state: 'm' })).status).toBe(400);
    expect((await startInApp({ mobile_state: 'x'.repeat(4000) })).status).toBe(400);
    expect((await startInApp({ purpose: 'reauth' })).status).toBe(400);
  });

  it('lets one client start only so many sign-ins, so the store cannot be filled', async () => {
    for (let started = 0; started < WEB_APP_STARTS_PER_CLIENT; started += 1) {
      expect((await startInApp()).status).toBe(200);
    }
    expect((await startInApp()).status).toBe(429);
  });

  it('tells the app to wait while the provider exchange is still running', async () => {
    let finish: (tokens: unknown) => void = () => {};
    exchangeCodeForTokens.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const started = await startInApp();
    const completing = completeInSafari(started.body.state);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const early = await redeemInApp({ state: started.body.state, code: '123456', code_verifier: verifier });
    expect(early.status).toBe(409);
    finish({ access_token: 'at', refresh_token: 'refresh-1', expires_in: 3600 });
    const completed = await completing;
    const redeemed = await redeemInApp({ state: started.body.state, code: completed.body.web_app_code, code_verifier: verifier });
    expect(redeemed.status).toBe(200);
  });

  it('ends the sign-in when the provider refuses the exchange', async () => {
    exchangeCodeForTokens.mockRejectedValueOnce(new Error('invalid_grant'));
    const started = await startInApp();
    expect((await completeInSafari(started.body.state)).status).toBe(401);
    const after = await redeemInApp({ state: started.body.state, code: '123456', code_verifier: verifier });
    expect(after.body.error).toBe('invalid_code');
  });

  it('only sends the provider back to the sign-in callback page', async () => {
    expect((await startInApp({ redirect_uri: `${ORIGIN}/en/mail` })).status).toBe(400);
    expect((await startInApp({ redirect_uri: `${ORIGIN}/en/auth/callback?x=1` })).status).toBe(400);
    expect((await startInApp({ redirect_uri: `${ORIGIN}/webmail/pt-BR/auth/callback` })).status).toBe(200);
  });

  it('asks the provider to pick an account when one is being added', async () => {
    const started = await startInApp({ select_account: true, login_hint: 'bob@example.org' });
    const authorize = new URL(started.body.authorize_url);
    expect(authorize.searchParams.get('prompt')).toBe('select_account');
    expect(authorize.searchParams.get('login_hint')).toBe('bob@example.org');
  });

  it('refuses a slot outside the account range instead of writing over the first account', async () => {
    const { state, code } = await signedInInSafari();
    jars.app.set('jmap_rt', 'first-account');
    const refused = await redeemInApp({ state, code, code_verifier: verifier, slot: 50 });
    expect(refused.body.error).toBe('invalid_request');
    expect(jars.app.get('jmap_rt')).toBe('first-account');
    expect((await redeemInApp({ state, code, code_verifier: verifier, slot: 1 })).status).toBe(200);
  });

  it('leaves the browser\'s own sign-in alone when the store is down', async () => {
    const shared = switchableSharedStore();
    setStoreForTests(shared);
    const started = await startInApp();
    jars.safari.set('sso_pending', 'its-own');
    shared.down = true;
    expect((await completeInSafari(started.body.state)).status).toBe(503);
    expect(jars.safari.get('sso_pending')).toBe('its-own');
  });

  it('refuses an ill-formed request', async () => {
    const { state, code } = await signedInInSafari();
    expect((await redeemInApp({ state, code: '12345', code_verifier: verifier })).body.error).toBe('invalid_request');
    expect((await redeemInApp({ state: 'plain-state', code, code_verifier: verifier })).body.error).toBe('invalid_request');
    expect((await redeemInApp({ state, code, code_verifier: 'short' })).body.error).toBe('invalid_request');
  });
});
