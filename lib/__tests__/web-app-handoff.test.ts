// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'crypto';

vi.mock('@/lib/auth/session-secret', () => ({
  getSessionSecret: () => 's'.repeat(64),
  hasSessionSecret: () => true,
}));

import {
  WEB_APP_CODE_TRIES,
  WEB_APP_DEADLINE_MS,
  WEB_APP_STARTS_IN_ALL,
  WEB_APP_STARTS_PER_CLIENT,
  WEB_APP_TTL_MS,
  holdWebAppSignIn,
  isWebAppCode,
  isWebAppState,
  newWebAppState,
  parkWebAppSignIn,
  redeemWebAppSignIn,
  reserveWebAppStart,
  takeWebAppSignIn,
  type WebAppSignIn,
} from '@/lib/auth/web-app-handoff';
import { setStoreForTests } from '@/lib/shared-store';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';
import { switchableSharedStore } from './helpers/shared-store-down';
import { isStoreUnavailable } from '@/lib/auth/store-unavailable';

const verifier = 'v'.repeat(43);
const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url');

const signIn: WebAppSignIn = {
  server_url: 'https://mail.example.org',
  server_id: null,
  access_token: 'at',
  refresh_token: 'refresh-secret-7f3a',
  id_token: 'idt',
  expires_in: 3600,
  signed_in_at: 1_000,
  remember: true,
};

async function parked(state = newWebAppState(), now = Date.now()) {
  await holdWebAppSignIn(state, { state, code_verifier: 'pkce' }, challenge, now);
  const taken = await takeWebAppSignIn(state, now);
  const code = await parkWebAppSignIn(state, taken!.challenge, signIn, taken!.deadline, now);
  return { state, code };
}

function otherCode(code: string): string {
  return code === '000000' ? '000001' : '000000';
}

beforeEach(() => {
  resetLocalStoreForTests();
  setStoreForTests(null);
});

afterEach(() => {
  setStoreForTests(null);
});

describe('web app sign-in states', () => {
  it('tells its own states from an ordinary sign-in\'s', () => {
    expect(isWebAppState(newWebAppState())).toBe(true);
    expect(isWebAppState('A'.repeat(43))).toBe(false);
    expect(isWebAppState(`${newWebAppState()}x`)).toBe(false);
    expect(isWebAppState(undefined)).toBe(false);
  });

  it('only takes six digits as a code', () => {
    expect(isWebAppCode('012345')).toBe(true);
    expect(isWebAppCode('12345')).toBe(false);
    expect(isWebAppCode('12345a')).toBe(false);
    expect(isWebAppCode(123456)).toBe(false);
  });
});

describe('the sign-in the installed app started', () => {
  it('is handed to the browser that comes back from the provider once', async () => {
    const state = newWebAppState();
    await holdWebAppSignIn(state, { state, code_verifier: 'pkce' }, challenge);
    expect(await takeWebAppSignIn(state)).toMatchObject({ pending: { state, code_verifier: 'pkce' }, challenge });
    expect(await takeWebAppSignIn(state)).toBeNull();
  });

  it('leaves a parked sign-in alone when the provider\'s answer is replayed', async () => {
    const { state, code } = await parked();
    expect(await takeWebAppSignIn(state)).toBeNull();
    expect(await redeemWebAppSignIn(state, verifier, code)).toMatchObject({ ok: true });
  });

  it('is gone after five minutes', async () => {
    const state = newWebAppState();
    const now = Date.now();
    await holdWebAppSignIn(state, { state }, challenge, now);
    expect(await takeWebAppSignIn(state, now + WEB_APP_TTL_MS + 1)).toBeNull();
  });
});

describe('redeeming the parked sign-in', () => {
  it('needs the app\'s verifier and the code the browser showed, and works once', async () => {
    const { state, code } = await parked();
    expect(isWebAppCode(code)).toBe(true);
    const result = await redeemWebAppSignIn(state, verifier, code);
    expect(result).toMatchObject({ ok: true, signIn: { access_token: 'at', refresh_token: 'refresh-secret-7f3a', remember: true } });
    expect(await redeemWebAppSignIn(state, verifier, code)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('gives nothing for the code without the app\'s verifier, and keeps it for the app', async () => {
    const { state, code } = await parked();
    expect(await redeemWebAppSignIn(state, 'w'.repeat(43), code)).toEqual({ ok: false, reason: 'verifier_mismatch' });
    expect(await redeemWebAppSignIn(state, verifier, code)).toMatchObject({ ok: true });
  });

  it('lets a mistyped code be typed again, until the tries run out', async () => {
    const { state, code } = await parked();
    for (let tried = 1; tried < WEB_APP_CODE_TRIES; tried += 1) {
      expect(await redeemWebAppSignIn(state, verifier, otherCode(code))).toEqual({ ok: false, reason: 'wrong_code', triesLeft: WEB_APP_CODE_TRIES - tried });
    }
    expect(await redeemWebAppSignIn(state, verifier, otherCode(code))).toEqual({ ok: false, reason: 'invalid' });
    expect(await redeemWebAppSignIn(state, verifier, code)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('says the browser hasn\'t finished while the provider still has the user', async () => {
    const state = newWebAppState();
    await holdWebAppSignIn(state, { state }, challenge);
    expect(await redeemWebAppSignIn(state, verifier, '123456')).toEqual({ ok: false, reason: 'not_ready' });
    expect(await takeWebAppSignIn(state)).not.toBeNull();
  });

  it('counts the token\'s lifetime down from when it was parked', async () => {
    const now = Date.now();
    const { state, code } = await parked(newWebAppState(), now);
    const result = await redeemWebAppSignIn(state, verifier, code, now + 60_000);
    expect(result).toMatchObject({ ok: true, signIn: { expires_in: 3540 } });
  });

  it('never outlives the ten minutes the app keeps its verifier, however slow the provider', async () => {
    const started = Date.now();
    const state = newWebAppState();
    await holdWebAppSignIn(state, { state }, challenge, started);
    const taken = await takeWebAppSignIn(state, started + WEB_APP_TTL_MS - 1000);
    const code = await parkWebAppSignIn(state, taken!.challenge, signIn, taken!.deadline, started + WEB_APP_DEADLINE_MS - 60_000);
    expect(await redeemWebAppSignIn(state, verifier, code, started + WEB_APP_DEADLINE_MS + 1)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('is gone five minutes after it was parked', async () => {
    const now = Date.now();
    const { state, code } = await parked(newWebAppState(), now);
    expect(await redeemWebAppSignIn(state, verifier, code, now + WEB_APP_TTL_MS + 1)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('works across replicas through the shared store, sealed', async () => {
    const shared = switchableSharedStore();
    setStoreForTests(shared);
    const { state, code } = await parked();
    const raw = await shared.kv.get(`web-app-sign-in:${createHash('sha256').update(state).digest('hex')}`);
    expect(raw).not.toBeNull();
    expect(raw).not.toContain('refresh-secret-7f3a');
    expect(await redeemWebAppSignIn(state, verifier, code)).toMatchObject({ ok: true });
  });

  it('refuses rather than guesses while the shared store is down', async () => {
    const shared = switchableSharedStore();
    setStoreForTests(shared);
    const { state, code } = await parked();
    shared.down = true;
    const error = await redeemWebAppSignIn(state, verifier, code).catch((e: unknown) => e);
    expect(isStoreUnavailable(error)).toBe(true);
    shared.down = false;
    expect(await redeemWebAppSignIn(state, verifier, code)).toMatchObject({ ok: true });
  });
});

describe('the ceiling across all clients', () => {
  it('is not used up by one IPv6 network', async () => {
    let started = 0;
    for (let i = 1; i <= WEB_APP_STARTS_IN_ALL; i++) if (await reserveWebAppStart(`2001:db8:1:2::${i.toString(16)}`)) started++;
    expect(started).toBe(WEB_APP_STARTS_PER_CLIENT);
    expect(await reserveWebAppStart('203.0.113.7')).toBe(true);
  });
});
