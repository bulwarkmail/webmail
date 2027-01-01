// @vitest-environment node
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));

import { getStore, setStoreForTests } from '@/lib/shared-store';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';
import type { RedeemBundle } from '@/lib/auth/pair-bundle';
import type { PairingGrant } from '@/lib/auth/pairing-store';
import { impersonationReplayCache } from '@/lib/impersonation/jwt';
import { consumeImpersonationJti } from '@/lib/impersonation/replay-store';
import { switchableSharedStore } from './helpers/shared-store-down';

// Sign-in state that lived in one process's memory or on its own disk
// (#1066): budgets, the mobile hand-off, "Link mobile app" pairing and used
// impersonation tokens. Behind a load balancer each request may reach
// another replica, so they live in the shared store.

describe('sign-in budgets with a shared store', () => {
  // With several replicas behind a load balancer every sign-in limit lived in
  // one process's memory: each replica granted its own five wrong passwords,
  // its own 30 pre-checks and its own pair step-ups (#1066). With a shared
  // store they are counted once for the whole deployment.

  const T0 = 1_800_000_000_000;
  const CLIENT = '198.51.100.7';
  let store: ReturnType<typeof switchableSharedStore>;

  /**
   * Another replica: a fresh copy of the module, and none of the process
   * state the auth stores pin on globalThis (only the store itself is shared).
   */
  async function replica<T>(load: () => Promise<T>): Promise<T> {
    vi.resetModules();
    const g = globalThis as Record<string, unknown>;
    delete g.__bulwarkPairAttempts;
    delete g.__bulwarkMobileHandoffStore;
    return load();
  }
  const budgets = () => replica(() => import('@/lib/auth/verify-budget'));
  const attempts = () => replica(() => import('@/lib/auth/pair-attempts'));
  const handoff = () => replica(() => import('@/lib/auth/handoff-store'));

  beforeEach(() => {
    resetLocalStoreForTests();
    store = switchableSharedStore();
    setStoreForTests(store);
  });

  afterEach(() => {
    setStoreForTests(null);
    resetLocalStoreForTests();
  });

  it('counts login failures of one client across replicas', async () => {
    const a = await budgets();
    for (let i = 0; i < 3; i++) {
      const attempt = await a.reserveLoginAttempt(CLIENT, T0);
      expect(attempt).not.toBeNull();
      await attempt!.fail(T0);
    }
    const b = await budgets();
    for (let i = 0; i < 2; i++) {
      const attempt = await b.reserveLoginAttempt(CLIENT, T0);
      expect(attempt).not.toBeNull();
      await attempt!.fail(T0);
    }
    const c = await budgets();
    expect(await c.reserveLoginAttempt(CLIENT, T0)).toBeNull();
    // Another client has its own budget, and the window still ends.
    expect(await c.reserveLoginAttempt('198.51.100.8', T0)).not.toBeNull();
    expect(await c.reserveLoginAttempt(CLIENT, T0 + 15 * 60 * 1000)).not.toBeNull();
  });

  it('admits right sign-ins at the same moment up to the in-flight cap on every replica, and counts an attempt once', async () => {
    const replicas = await Promise.all([budgets(), budgets(), budgets()]);
    const inFlight = [];
    for (let i = 0; i < 10; i++) {
      const attempt = await replicas[i % 3]!.reserveLoginAttempt(CLIENT, T0);
      expect(attempt).not.toBeNull();
      inFlight.push(attempt!);
    }
    // The checks are still running and the shared in-flight cap is reached.
    expect(await (await budgets()).reserveLoginAttempt(CLIENT, T0)).toBeNull();
    // One turns out right: its slot frees, and no failure was counted.
    await inFlight[0]!.refund();
    await inFlight[0]!.refund();
    const extra = await (await budgets()).reserveLoginAttempt(CLIENT, T0);
    expect(extra).not.toBeNull();
    expect(await (await budgets()).reserveLoginAttempt(CLIENT, T0)).toBeNull();
    for (const attempt of inFlight.slice(1)) await attempt.refund();
    await extra!.refund();

    const wrong = [];
    for (let i = 0; i < 5; i++) {
      const attempt = await (await budgets()).reserveLoginAttempt(CLIENT, T0);
      expect(attempt).not.toBeNull();
      await attempt!.fail(T0);
      wrong.push(attempt!);
    }
    const b = await budgets();
    expect(await b.reserveLoginAttempt(CLIENT, T0)).toBeNull();
    expect(await b.reserveLoginAttempt(CLIENT, T0)).toBeNull();
    // Settling the same attempt again, as a failure or as right, changes nothing.
    await wrong[0]!.fail(T0);
    await wrong[0]!.refund();
    const c = await budgets();
    expect(await c.reserveLoginAttempt(CLIENT, T0)).toBeNull();
    const other = await c.reserveLoginAttempt('198.51.100.8', T0);
    expect(other).not.toBeNull();
    await other!.refund();
  });

  it('bounds a parallel burst of wrong passwords across replicas at the in-flight cap', async () => {
    const replicas = await Promise.all([budgets(), budgets(), budgets()]);
    const inFlight = [];
    for (let i = 0; i < 10; i++) {
      const attempt = await replicas[i % 3]!.reserveLoginAttempt(CLIENT, T0);
      expect(attempt).not.toBeNull();
      inFlight.push(attempt!);
    }
    expect(await (await budgets()).reserveLoginAttempt(CLIENT, T0)).toBeNull();
    for (const attempt of inFlight) await attempt.fail(T0);
    // All ten wrong tries were counted; the client is over its five failures.
    expect(await (await budgets()).reserveLoginAttempt(CLIENT, T0)).toBeNull();
  });

  it('lets a check that got a freed slot see the failure that freed it', async () => {
    // A steady stream of wrong passwords: each check that ends makes room for
    // the next one at once, while the store is still busy counting.
    let running = 0;
    let wrong = 0;
    const counting: Promise<void>[] = [];
    const budget = await budgets();
    const guess = async () => {
      for (;;) {
        const attempt = await budget.reserveLoginAttempt(CLIENT, T0);
        if (!attempt) return;
        running++;
        expect(running).toBeLessThanOrEqual(10);
        await new Promise((resolve) => setTimeout(resolve, 1));
        running--;
        wrong++;
        counting.push(attempt.fail(T0));
      }
    };
    const hit = store.counters.hit.bind(store.counters);
    store.counters.hit = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return hit(...args);
    };
    await Promise.all(Array.from({ length: 40 }, guess));
    await Promise.all(counting);
    expect(wrong).toBeLessThanOrEqual(10);
  });

  it('keeps the slot when the failure could not be counted', async () => {
    const budget = await budgets();
    const attempt = await budget.reserveLoginAttempt(CLIENT, T0);
    store.down = true;
    await attempt!.fail(T0);
    store.down = false;
    const rest = [];
    for (let i = 0; i < 9; i++) rest.push(await budget.reserveLoginAttempt(CLIENT, T0));
    expect(rest.every(Boolean)).toBe(true);
    expect(await budget.reserveLoginAttempt(CLIENT, T0)).toBeNull();
  });

  it('frees an in-flight slot on either settle across replicas', async () => {
    const inFlight = [];
    for (let i = 0; i < 10; i++) {
      const attempt = await (await budgets()).reserveLoginAttempt(CLIENT, T0);
      expect(attempt).not.toBeNull();
      inFlight.push(attempt!);
    }
    // A right check frees its slot without counting a failure.
    await inFlight[0]!.refund();
    const afterRefund = await (await budgets()).reserveLoginAttempt(CLIENT, T0);
    expect(afterRefund).not.toBeNull();
    // A wrong one frees its slot and leaves room for eight in all.
    await inFlight[1]!.fail(T0);
    await inFlight[2]!.refund();
    expect(await (await budgets()).reserveLoginAttempt(CLIENT, T0)).toBeNull();
    await inFlight[3]!.refund();
    const afterFail = await (await budgets()).reserveLoginAttempt(CLIENT, T0);
    expect(afterFail).not.toBeNull();
    expect(await (await budgets()).reserveLoginAttempt(CLIENT, T0)).toBeNull();
    for (const attempt of inFlight.slice(4)) await attempt.refund();
    await afterFail!.refund();
    await afterRefund!.refund();
  });

  it('clears in-flight slots at the end of the window without touching the next window', async () => {
    const client = '198.51.100.88';
    const old = [];
    for (let i = 0; i < 10; i++) {
      const attempt = await (await budgets()).reserveLoginAttempt(client, T0);
      expect(attempt).not.toBeNull();
      old.push(attempt!);
    }
    expect(await (await budgets()).reserveLoginAttempt(client, T0)).toBeNull();
    const next = T0 + 15 * 60 * 1000;
    const first = await (await budgets()).reserveLoginAttempt(client, next);
    expect(first).not.toBeNull();
    // A late settle of an old attempt doesn't free a slot in the new window.
    await old[0]!.refund();
    const rest = [];
    for (let i = 0; i < 9; i++) {
      const attempt = await (await budgets()).reserveLoginAttempt(client, next);
      expect(attempt).not.toBeNull();
      rest.push(attempt!);
    }
    expect(await (await budgets()).reserveLoginAttempt(client, next)).toBeNull();
    for (const attempt of rest) await attempt.refund();
    await first!.refund();
  });

  it('holds the pre-check ceiling of 30 across clients and replicas', async () => {
    for (let i = 0; i < 30; i++) {
      const replicaBudget = i % 3 === 0 ? await budgets() : (await import('@/lib/auth/verify-budget'));
      const attempt = await replicaBudget.reserveVerifyProbe(`203.0.113.${i}`, T0);
      expect(attempt).not.toBeNull();
      await attempt!.fail(T0);
    }
    const other = await budgets();
    expect(await other.reserveVerifyProbe('203.0.113.200', T0)).toBeNull();
  });

  it('does not spend the pre-check ceiling on probes that turn out right', async () => {
    for (let i = 0; i < 40; i++) {
      const replicaBudget = i % 3 === 0 ? await budgets() : (await import('@/lib/auth/verify-budget'));
      const attempt = await replicaBudget.reserveVerifyProbe(`203.0.113.${i}`, T0);
      expect(attempt).not.toBeNull();
      await attempt!.refund();
    }
    // All 30 failures the ceiling holds are still free.
    for (let i = 0; i < 30; i++) {
      const attempt = await (await budgets()).reserveVerifyProbe(`198.51.100.${i}`, T0);
      expect(attempt).not.toBeNull();
      await attempt!.fail(T0);
    }
    expect(await (await budgets()).reserveVerifyProbe('203.0.113.200', T0)).toBeNull();
  });

  it('counts running pre-checks and failures together against the ceiling', async () => {
    const budget = await budgets();
    for (let i = 0; i < 20; i++) await (await budget.reserveVerifyProbe(`203.0.113.${i}`, T0))!.fail(T0);
    const running = [];
    for (let i = 0; i < 10; i++) running.push(await budget.reserveVerifyProbe(`198.51.100.${i}`, T0));
    expect(running.every(Boolean)).toBe(true);
    expect(await budget.reserveVerifyProbe('203.0.113.200', T0)).toBeNull();
    // The refused one took no slot: one that ends makes room for one.
    await running[0]!.refund();
    expect(await budget.reserveVerifyProbe('203.0.113.200', T0)).not.toBeNull();
    expect(await budget.reserveVerifyProbe('203.0.113.201', T0)).toBeNull();
  });

  it('bounds a burst of pre-check probes across replicas at the shared in-flight cap', async () => {
    const inFlight = [];
    for (let i = 0; i < 30; i++) {
      const replicaBudget = i % 3 === 0 ? await budgets() : (await import('@/lib/auth/verify-budget'));
      const attempt = await replicaBudget.reserveVerifyProbe(`203.0.113.${i}`, T0);
      expect(attempt).not.toBeNull();
      inFlight.push(attempt!);
    }
    expect(await (await budgets()).reserveVerifyProbe('203.0.113.200', T0)).toBeNull();
    await inFlight[0]!.refund();
    const freed = await (await budgets()).reserveVerifyProbe('203.0.113.200', T0);
    expect(freed).not.toBeNull();
    await freed!.refund();
    for (const attempt of inFlight.slice(1)) await attempt.refund();
  });

  it('refuses rather than allows when the store is down', async () => {
    const a = await budgets();
    store.down = true;
    await expect(a.reserveLoginAttempt(CLIENT, T0)).rejects.toThrow('down');
    await expect(a.reserveVerifyProbe(CLIENT, T0)).rejects.toThrow('down');
  });

  it('counts pair step-up failures of one account across replicas', async () => {
    const key = 'https://mail.example.org|alice@example.org';
    for (let i = 0; i < 5; i++) {
      const replicaAttempts = await attempts();
      expect(await replicaAttempts.reservePairStepUp(key, T0 + i)).not.toBeNull();
      await replicaAttempts.settlePairStepUp(key, 'wrong_credential', T0 + i);
    }
    const next = await attempts();
    expect(await next.reservePairStepUp(key, T0 + 10)).toBeNull();

    // An attempt that said nothing about the password is given back.
    await next.clearPairStepUpFailures(key);
    expect(await next.reservePairStepUp(key, T0 + 20)).not.toBeNull();
    await (await attempts()).settlePairStepUp(key, 'other', T0 + 20);
    for (let i = 0; i < 5; i++) expect(await (await attempts()).reservePairStepUp(key, T0 + 30)).not.toBeNull();
    expect(await (await attempts()).reservePairStepUp(key, T0 + 30)).toBeNull();
  });

  it('gives an attempt back only to the windows it was counted in', async () => {
    const key = 'https://mail.example.org|carol@example.org';
    const early = await (await attempts()).reservePairStepUp(key, T0);
    expect(early).not.toBeNull();
    // The 15-minute window has reset; five new attempts fill the next one.
    const later = T0 + 16 * 60 * 1000;
    for (let i = 0; i < 5; i++) expect(await (await attempts()).reservePairStepUp(key, later)).not.toBeNull();
    // The early attempt turns out not to count: the new window keeps its five.
    await (await attempts()).settlePairStepUp(key, 'other', later, early!);
    expect(await (await attempts()).reservePairStepUp(key, later)).toBeNull();
  });

  it('caps pair step-ups at 20 a day across replicas', async () => {
    const key = 'https://mail.example.org|bob@example.org';
    let now = T0;
    for (let i = 0; i < 20; i++) {
      if (i > 0 && i % 5 === 0) now += 15 * 60 * 1000;
      expect(await (await attempts()).reservePairStepUp(key, now)).not.toBeNull();
    }
    now += 15 * 60 * 1000;
    expect(await (await attempts()).reservePairStepUp(key, now)).toBeNull();
    expect(await (await attempts()).reservePairStepUp(key, T0 + 24 * 60 * 60 * 1000)).not.toBeNull();
  });

  it('counts hand-off creates and redeems across replicas', async () => {
    for (let i = 0; i < 10; i++) expect(await (await handoff()).reserveHandoffCreate(CLIENT, T0)).toBe(true);
    expect(await (await handoff()).reserveHandoffCreate(CLIENT, T0)).toBe(false);
    for (let i = 0; i < 10; i++) {
      const attempt = await (await handoff()).reserveHandoffRedeem(CLIENT, T0);
      expect(attempt).not.toBeNull();
      await attempt!.fail(T0);
    }
    expect(await (await handoff()).reserveHandoffRedeem(CLIENT, T0)).toBeNull();
  });

  it('stops a steady stream from many subnets of one IPv6 network at its limit, across replicas', async () => {
    const mods = [await budgets(), await budgets()];
    let wrong = 0;
    let next = 0;
    await Promise.all(Array.from({ length: 30 }, async (_, worker) => {
      for (let round = 0; round < 6; round++) {
        const attempt = await mods[worker % 2].reserveLoginAttempt(`2001:db8:50:${(next++ % 256).toString(16)}::1`, T0);
        if (!attempt) continue;
        wrong++;
        await attempt.fail(T0);
      }
    }));
    expect(wrong).toBeGreaterThan(10);
    expect(wrong).toBeLessThanOrEqual(20);
    expect(await store.counters.get('budget:login:client:2001:db8:50:0::/56', T0)).toMatchObject({ count: wrong });
  });

  it('shares IPv6 /56 and /48 counts across replicas in one round trip and allocates no keys past a full step', async () => {
    const reserveSpy = vi.spyOn(store.counters, 'reserve');
    const refundSpy = vi.spyOn(store.counters, 'refund');
    const a = await budgets();
    const b = await budgets();

    // 20 across replicas fill 2001:db8:30:0::/56; one reserve call per attempt.
    for (let i = 0; i < 20; i++) {
      const mod = i % 2 === 0 ? a : b;
      expect(await mod.reserveLoginAttempt(`2001:db8:30:${i.toString(16)}::1`, T0)).not.toBeNull();
    }
    expect(reserveSpy).toHaveBeenCalledTimes(20);
    expect(await b.reserveLoginAttempt('2001:db8:30:ff::1', T0)).toBeNull();
    // Refused attempt created no /64 counter for the new subnet.
    expect(await store.counters.get('budget:login:inflight:client:2001:db8:30:ff::/64', T0)).toBeNull();
    // Neighbour in next /56 of the same /48 gets 20 more, filling 2001:db8:30::/48 at 40.
    for (let i = 0; i < 20; i++) {
      const mod = i % 2 === 0 ? a : b;
      expect(await mod.reserveLoginAttempt(`2001:db8:30:${(0x100 + i).toString(16)}::1`, T0)).not.toBeNull();
    }
    expect(await a.reserveLoginAttempt('2001:db8:30:200::1', T0)).toBeNull();
    expect(await store.counters.get('budget:login:inflight:client:2001:db8:30:200::/64', T0)).toBeNull();
    // Neighbour outside the /48 still gets in, and a refund takes one call.
    const neighbour = await b.reserveLoginAttempt('2001:db8:31:0::1', T0);
    expect(neighbour).not.toBeNull();
    await neighbour!.refund();
    expect(refundSpy).toHaveBeenCalledTimes(1);
    expect(await store.counters.get('budget:login:inflight:client:2001:db8:31::/48', T0)).toMatchObject({ count: 0 });
  });
});

describe('the mobile hand-off with a shared store', () => {
  // The mobile hand-off parked its sign-in in one process's memory (#1066).
  // The SSO hand-off is three requests from two clients (sso/complete parks,
  // the page confirms, the app redeems), so behind a load balancer each could
  // reach another replica and get invalid_code.

  const T0 = 1_800_000_000_000;
  const VERIFIER = 'v'.repeat(43);
  const CHALLENGE = createHash('sha256').update(VERIFIER, 'ascii').digest('base64url');
  const PASSWORD_BUNDLE: RedeemBundle = { flow: 'password', server_url: 'https://mail.example.org', username: 'alice@example.org', password: 'hunter2-secret' };
  let store: ReturnType<typeof switchableSharedStore>;

  /** Another replica: a fresh module copy without this process's own map. */
  async function replica() {
    vi.resetModules();
    delete (globalThis as Record<string, unknown>).__bulwarkMobileHandoffStore;
    return import('@/lib/auth/handoff-store');
  }

  beforeEach(() => {
    vi.stubEnv('SESSION_SECRET', 'a-test-session-secret-of-at-least-32-chars');
    resetLocalStoreForTests();
    store = switchableSharedStore();
    setStoreForTests(store);
  });

  afterEach(() => {
    setStoreForTests(null);
    resetLocalStoreForTests();
    vi.unstubAllEnvs();
  });

  it('redeems on another replica a code parked on this one, only once', async () => {
    const browser = await replica();
    const code = await browser.stashHandoff(PASSWORD_BUNDLE, { challenge: CHALLENGE, state: 's-1' }, T0);

    const apps = await Promise.all([replica(), replica(), replica()]);
    const results = await Promise.all(apps.map((app) => app.redeemHandoff(code, VERIFIER, T0 + 1000)));
    expect(results.filter((r) => r.ok)).toEqual([{ ok: true, bundle: PASSWORD_BUNDLE, state: 's-1' }]);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, reason: 'invalid' }, { ok: false, reason: 'invalid' }]);
  });

  it('parks on one replica, confirms on a second and redeems on a third', async () => {
    const code = await (await replica()).stashHandoff(PASSWORD_BUNDLE, { challenge: CHALLENGE, state: 's-2', awaitConfirm: true }, T0);
    expect(await (await replica()).confirmHandoff(code, T0 + 60_000)).toBe(true);
    // Confirmed once only.
    expect(await (await replica()).confirmHandoff(code, T0 + 60_001)).toBe(false);
    // Its 60 seconds started at the confirmation.
    expect(await (await replica()).redeemHandoff(code, VERIFIER, T0 + 110_000)).toMatchObject({ ok: true, state: 's-2' });
  });

  it('spends an unconfirmed code on the first attempt, on any replica', async () => {
    // Parked on A (the SSO callback), tried too early on B: A can't confirm it any more.
    const a = await replica();
    const code = await a.stashHandoff(PASSWORD_BUNDLE, { challenge: CHALLENGE, state: 's', awaitConfirm: true }, T0);
    const g = globalThis as Record<string, unknown>;
    const aMemory = g.__bulwarkMobileHandoffStore;
    expect(await (await replica()).redeemHandoff(code, VERIFIER, T0 + 1)).toEqual({ ok: false, reason: 'invalid' });
    // Back on A, with A's own memory.
    g.__bulwarkMobileHandoffStore = aMemory;
    expect(await a.confirmHandoff(code, T0 + 2)).toBe(false);
    expect(await a.redeemHandoff(code, VERIFIER, T0 + 3)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('still hands out the sign-in when the tombstone after the redeem cannot be written', async () => {
    const code = await (await replica()).stashHandoff(PASSWORD_BUNDLE, { challenge: CHALLENGE, state: 's' }, T0);
    const app = await replica();
    vi.spyOn(store.kv, 'set').mockRejectedValueOnce(Object.assign(new Error('down (test)'), { name: 'StoreUnavailableError' }));
    expect(await app.redeemHandoff(code, VERIFIER, T0 + 1)).toMatchObject({ ok: true, bundle: PASSWORD_BUNDLE });
    vi.restoreAllMocks();
  });

  it('spends a code on a wrong verifier and tells a late attempt it expired', async () => {
    const code = await (await replica()).stashHandoff(PASSWORD_BUNDLE, { challenge: CHALLENGE, state: 's' }, T0);
    expect(await (await replica()).redeemHandoff(code, 'w'.repeat(43), T0 + 1)).toEqual({ ok: false, reason: 'verifier_mismatch' });
    expect(await (await replica()).redeemHandoff(code, VERIFIER, T0 + 2)).toEqual({ ok: false, reason: 'invalid' });
    expect(await (await replica()).redeemHandoff(code, VERIFIER, T0 + 61_000)).toEqual({ ok: false, reason: 'expired' });
  });

  it('keeps the sign-in sealed and the code hashed in the store', async () => {
    const code = await (await replica()).stashHandoff(PASSWORD_BUNDLE, { challenge: CHALLENGE, state: 's' }, T0);
    const raw = await getStore().kv.get(`handoff:${createHash('sha256').update(code).digest('hex')}`);
    expect(raw).toBeTruthy();
    expect(raw).not.toContain('hunter2-secret');
    expect(await getStore().kv.get(`handoff:${code}`)).toBeNull();
  });

  it('parks and redeems nothing while the store is down', async () => {
    const browser = await replica();
    const code = await browser.stashHandoff(PASSWORD_BUNDLE, { challenge: CHALLENGE, state: 's' }, T0);
    store.down = true;
    await expect(browser.stashHandoff(PASSWORD_BUNDLE, { challenge: CHALLENGE, state: 's' }, T0)).rejects.toThrow('down');
    await expect(browser.redeemHandoff(code, VERIFIER, T0 + 1)).rejects.toThrow('down');
    await expect(browser.confirmHandoff(code, T0 + 1)).rejects.toThrow('down');
    store.down = false;
    expect(await (await replica()).redeemHandoff(code, VERIFIER, T0 + 2)).toMatchObject({ ok: true });
  });

  describe('what a shared store holds after a sign-in stops being any use', () => {
    const key = (code: string) => 'handoff:' + createHash('sha256').update(code).digest('hex');
    const DESKTOP = { flow: 'desktop-tokens' as const, server_url: 'https://mail.example.org', server_id: null, custom: false, access_token: 'a', refresh_token: 'r', expires_in: 60, signed_in_at: 1 };

    it('a record with a sign-in in it is gone from the store at its real expiry, and a late code is still told so', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(T0);
      const { stashHandoff, redeemHandoff, HANDOFF_TTL_MS } = await replica();
      const code = await stashHandoff(PASSWORD_BUNDLE, { challenge: CHALLENGE, state: 's' }, T0);
      expect(await getStore().kv.get(key(code))).not.toBeNull();
      vi.setSystemTime(T0 + HANDOFF_TTL_MS + 1);
      expect(await getStore().kv.get(key(code))).toBeNull();
      expect(await redeemHandoff(code, VERIFIER, T0 + HANDOFF_TTL_MS + 1)).toEqual({ ok: false, reason: 'expired' });
      vi.useRealTimers();
    });

    it('a confirmed code stays no longer than its 60 seconds', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(T0);
      const { stashHandoff, confirmHandoff, HANDOFF_TTL_MS } = await replica();
      const code = await stashHandoff(DESKTOP, { challenge: CHALLENGE, state: 's', awaitConfirm: true }, T0);
      expect(await confirmHandoff(code, T0)).toBe(true);
      vi.setSystemTime(T0 + HANDOFF_TTL_MS + 1);
      expect(await getStore().kv.get(key(code))).toBeNull();
      vi.useRealTimers();
    });

    it('a discard takes the sign-in out at once, gives it back once, and only the desktop\'s', async () => {
      const { stashHandoff, discardDesktopHandoff, redeemHandoff } = await replica();
      const code = await stashHandoff(DESKTOP, { challenge: CHALLENGE, state: 's', awaitConfirm: true });
      const other = await replica();
      expect(await other.discardDesktopHandoff(code)).toMatchObject({ refresh_token: 'r' });
      expect(await discardDesktopHandoff(code)).toBeNull();
      expect((await redeemHandoff(code, VERIFIER)).ok).toBe(false);
      const phone = await stashHandoff(PASSWORD_BUNDLE, { challenge: CHALLENGE, state: 's' });
      expect(await discardDesktopHandoff(phone)).toBeNull();
      expect((await redeemHandoff(phone, VERIFIER)).ok).toBe(true);
    });
  });
});

describe('the pairing store with a shared store', () => {
  // "Link mobile app" kept its grants, codes and status index in one process's
  // memory (#1066). Behind a load balancer the phone's redeem, the desktop's
  // status polls and a sign-out each land on any replica, so the records live
  // in the shared store, sealed with the session key.

  const OWNER = '0:alice@example.org';
  const BASE = 'https://webmail.example';
  const T0 = 1_800_000_000_000;
  const GRANT_TTL_MS = 5 * 60 * 1000;

  const GRANT: PairingGrant = {
    flow: 'oauth',
    serverUrl: 'https://mail.example.org',
    serverId: null,
    accessToken: 'access-secret-1',
    refreshToken: 'refresh-secret-1',
    expiresIn: 3600,
    issuedAt: T0,
    tokenEndpoint: 'https://mail.example.org/auth/token',
    clientId: 'bulwark-webmail',
    confidential: false,
    trusted: true,
  };

  const APP_GRANT: PairingGrant = {
    flow: 'password',
    serverUrl: 'https://mail.example.org',
    username: 'alice@example.org',
    password: 'app-secret',
    credential: 'app-password',
    appPasswordId: 'ap-1',
  };

  let store: ReturnType<typeof switchableSharedStore>;

  /**
   * Another replica: a fresh module copy and none of the process state the
   * pairing store pins on globalThis. Only the shared store is common.
   */
  async function replica(disposer?: (grant: PairingGrant) => unknown) {
    vi.resetModules();
    const pinned = (globalThis as unknown as Record<string, { sweepTimer?: ReturnType<typeof setInterval> } | undefined>).__bulwarkPairingStore;
    if (pinned?.sweepTimer) clearInterval(pinned.sweepTimer);
    delete (globalThis as Record<string, unknown>).__bulwarkPairingStore;
    const mod = await import('@/lib/auth/pairing-store');
    if (disposer) mod.registerGrantDisposer(disposer);
    return mod;
  }

  beforeEach(() => {
    vi.stubEnv('SESSION_SECRET', 'a-test-session-secret-of-at-least-32-chars');
    resetLocalStoreForTests();
    store = switchableSharedStore();
    setStoreForTests(store);
  });

  afterEach(() => {
    setStoreForTests(null);
    resetLocalStoreForTests();
    vi.unstubAllEnvs();
  });

  it('redeems on another replica a code stashed on this one, exactly once', async () => {
    const desktop = await replica();
    const grantId = await desktop.stashGrant(GRANT, OWNER, T0);
    const pairing = (await desktop.createPairingCode(grantId, OWNER, BASE, T0))!;
    expect(pairing).not.toBeNull();

    const phones = await Promise.all([replica(), replica(), replica()]);
    const results = await Promise.all(phones.map((phone) => phone.redeemPairingCode(pairing.code, T0 + 1000)));
    expect(results.filter((r) => r.ok)).toEqual([{ ok: true, grant: GRANT, webmailBase: BASE }]);
    expect(results.filter((r) => !r.ok)).toEqual([{ ok: false, reason: 'used' }, { ok: false, reason: 'used' }]);

    const late = await replica();
    expect(await late.redeemPairingCode(pairing.code, T0 + 2000)).toEqual({ ok: false, reason: 'used' });
    expect(await late.isGrantAvailable(grantId, OWNER, T0 + 2000)).toBe(false);
  });

  it('answers status polls on any replica: pending, then redeemed', async () => {
    const desktop = await replica();
    const grantId = await desktop.stashGrant(GRANT, OWNER, T0);
    const pairing = (await desktop.createPairingCode(grantId, OWNER, BASE, T0))!;

    expect(await (await replica()).getPairingStatus(pairing.statusId, T0 + 1)).toBe('pending');
    expect(await (await replica()).redeemPairingCode(pairing.code, T0 + 2)).toMatchObject({ ok: true });
    expect(await (await replica()).getPairingStatus(pairing.statusId, T0 + 3)).toBe('redeemed');
    expect(await (await replica()).getPairingStatus('0'.repeat(32), T0 + 3)).toBe('unknown');
  });

  it('lets only the newest QR redeem, and tells a late scan of an older one it was used', async () => {
    const desktop = await replica();
    const grantId = await desktop.stashGrant(GRANT, OWNER, T0);
    const first = (await desktop.createPairingCode(grantId, OWNER, BASE, T0))!;
    const second = (await (await replica()).createPairingCode(grantId, OWNER, BASE, T0 + 1000))!;

    const phone = await replica();
    expect(await phone.getPairingStatus(first.statusId, T0 + 1001)).toBe('expired');
    expect(await phone.redeemPairingCode(first.code, T0 + 1001)).toEqual({ ok: false, reason: 'expired' });
    expect(await phone.redeemPairingCode(second.code, T0 + 2000)).toMatchObject({ ok: true });
    expect(await phone.redeemPairingCode(first.code, T0 + 2001)).toEqual({ ok: false, reason: 'used' });
    expect(await phone.getPairingStatus(first.statusId, T0 + 2001)).toBe('expired');
  });

  it('keeps only the last few replaced codes of a grant', async () => {
    const desktop = await replica();
    const id = await desktop.stashGrant(GRANT, OWNER, T0);
    const all = [];
    for (let i = 0; i < 8; i++) all.push((await desktop.createPairingCode(id, OWNER, BASE, T0 + i))!);
    const phone = await replica();
    expect(await phone.getPairingStatus(all[7].statusId, T0 + 10)).toBe('pending');
    expect(await phone.getPairingStatus(all[4].statusId, T0 + 10)).toBe('expired');
    expect(await phone.getPairingStatus(all[3].statusId, T0 + 10)).toBe('unknown');
    expect(await phone.redeemPairingCode(all[0].code, T0 + 10)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('stops a QR when the desktop signs out through another replica', async () => {
    const desktop = await replica();
    const grantId = await desktop.stashGrant(GRANT, OWNER, T0);
    const pairing = (await desktop.createPairingCode(grantId, OWNER, BASE, T0))!;

    await (await replica()).discardGrant(grantId, T0 + 1);

    const phone = await replica();
    expect(await phone.getPairingStatus(pairing.statusId, T0 + 2)).toBe('expired');
    expect(await phone.redeemPairingCode(pairing.code, T0 + 2)).toEqual({ ok: false, reason: 'expired' });
    expect(await phone.createPairingCode(grantId, OWNER, BASE, T0 + 2)).toBeNull();
  });

  it('keeps grants of other owners apart and lets a code never outlive its grant', async () => {
    const desktop = await replica();
    const grantId = await desktop.stashGrant(GRANT, OWNER, T0);
    expect(await desktop.isGrantAvailable(grantId, '1:alice@example.org', T0)).toBe(false);
    expect(await desktop.createPairingCode(grantId, '0:mallory@example.org', BASE, T0)).toBeNull();

    const late = (await desktop.createPairingCode(grantId, OWNER, BASE, T0 + GRANT_TTL_MS - 30_000))!;
    expect(late.expiresIn).toBe(30);
    const phone = await replica();
    expect(await phone.redeemPairingCode(late.code, T0 + GRANT_TTL_MS)).toEqual({ ok: false, reason: 'expired' });
    expect(await phone.isGrantAvailable(grantId, OWNER, T0 + GRANT_TTL_MS)).toBe(false);
  });

  it('disposes of an unredeemed grant from whichever replica handles pairing next, once', async () => {
    const disposed: PairingGrant[] = [];
    const desktop = await replica((g) => disposed.push(g));
    await desktop.stashGrant(APP_GRANT, OWNER, T0);
    const redeemedId = await desktop.stashGrant(APP_GRANT, OWNER, T0);
    const code = (await desktop.createPairingCode(redeemedId, OWNER, BASE, T0))!;
    expect((await desktop.redeemPairingCode(code.code, T0 + 1)).ok).toBe(true);

    // A replica that can't dispose (never loaded the step-up code) leaves it.
    await (await replica()).getPairingStatus('0'.repeat(32), T0 + GRANT_TTL_MS + 1);
    expect(disposed).toEqual([]);

    // The next one that can, does: once, and not the redeemed grant.
    await (await replica((g) => disposed.push(g))).getPairingStatus('0'.repeat(32), T0 + GRANT_TTL_MS + 2);
    await (await replica((g) => disposed.push(g))).getPairingStatus('0'.repeat(32), T0 + GRANT_TTL_MS + 3);
    expect(disposed).toEqual([APP_GRANT]);
  });

  it('disposes of a grant discarded on another replica once', async () => {
    const disposed: PairingGrant[] = [];
    const desktop = await replica((g) => disposed.push(g));
    const grantId = await desktop.stashGrant(APP_GRANT, OWNER, T0);
    await (await replica((g) => disposed.push(g))).discardGrant(grantId, T0 + 1);
    await (await replica((g) => disposed.push(g))).discardGrant(grantId, T0 + 2);
    await (await replica((g) => disposed.push(g))).isGrantAvailable(grantId, OWNER, T0 + GRANT_TTL_MS + 1);
    expect(disposed).toEqual([APP_GRANT]);
  });

  it('keeps the secrets sealed and the codes hashed in the store', async () => {
    const desktop = await replica();
    const grantId = await desktop.stashGrant(GRANT, OWNER, T0);
    const pairing = (await desktop.createPairingCode(grantId, OWNER, BASE, T0))!;
    const raw = await getStore().kv.get(`pairing:grant:${grantId}`);
    expect(raw).toBeTruthy();
    expect(raw).not.toContain('access-secret-1');
    expect(raw).not.toContain('alice');
    expect(await getStore().kv.get(`pairing:code:${pairing.code}`)).toBeNull();
  });

  it('issues and redeems nothing while the store is down, and disposes of what it could not keep', async () => {
    const disposed: PairingGrant[] = [];
    const desktop = await replica((g) => disposed.push(g));
    const grantId = await desktop.stashGrant(GRANT, OWNER, T0);
    const pairing = (await desktop.createPairingCode(grantId, OWNER, BASE, T0))!;

    store.down = true;
    await expect(desktop.stashGrant(APP_GRANT, OWNER, T0)).rejects.toThrow('down');
    expect(disposed).toEqual([APP_GRANT]);
    await expect(desktop.redeemPairingCode(pairing.code, T0 + 1)).rejects.toThrow('down');
    await expect(desktop.getPairingStatus(pairing.statusId, T0 + 1)).rejects.toThrow('down');

    // Back up: the code was never spent.
    store.down = false;
    expect(await (await replica()).redeemPairingCode(pairing.code, T0 + 2)).toMatchObject({ ok: true });
  });

  describe('app-password disposal with a shared store, as time passes', () => {
    // Fake Date: the fake store's own expiries follow it, as Redis TTLs follow the wall clock.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(T0);
    });
    afterEach(() => vi.useRealTimers());

    const later = (ms: number) => vi.setSystemTime(Date.now() + ms);

    for (const idle of [7 * 60_000, 20 * 60_000, 2 * 24 * 60 * 60_000]) {
      it(`disposes of an abandoned grant when pairing is next used ${Math.round(idle / 60_000)} min later, once`, async () => {
        const disposed: PairingGrant[] = [];
        await (await replica((g) => disposed.push(g))).stashGrant(APP_GRANT, OWNER);
        later(idle);
        await (await replica((g) => disposed.push(g))).getPairingStatus('0'.repeat(32));
        later(60_000);
        await (await replica((g) => disposed.push(g))).getPairingStatus('0'.repeat(32));
        expect(disposed).toEqual([APP_GRANT]);
      });
    }

    it('never disposes of a redeemed grant, even after its record is gone', async () => {
      const disposed: PairingGrant[] = [];
      const desktop = await replica((g) => disposed.push(g));
      const id = await desktop.stashGrant(APP_GRANT, OWNER);
      const code = (await desktop.createPairingCode(id, OWNER, BASE))!;
      expect((await (await replica()).redeemPairingCode(code.code)).ok).toBe(true);
      later(2 * 24 * 60 * 60_000);
      await (await replica((g) => disposed.push(g))).getPairingStatus('0'.repeat(32));
      expect(disposed).toEqual([]);
    });

    it('sweeps from a timer in the process holding the disposer, without any request', async () => {
      vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
      vi.setSystemTime(T0);
      const disposed: PairingGrant[] = [];
      const desktop = await replica((g) => disposed.push(g));
      await desktop.stashGrant(APP_GRANT, OWNER);
      await vi.advanceTimersByTimeAsync(7 * 60_000);
      expect(disposed).toEqual([APP_GRANT]);
      desktop.resetPairingStoreForTests();
    });

    it('deletes an app password later when the mail server was down, on whichever replica sweeps then', async () => {
      const tried: string[] = [];
      let mailServerUp = false;
      const disposer = (name: string) => async () => { tried.push(name); return mailServerUp; };
      const a = await replica(disposer('a'));
      const id = await a.stashGrant(APP_GRANT, OWNER);
      await a.discardGrant(id);
      await vi.waitFor(() => expect(tried).toEqual(['a']));
      // Not again at once, by nobody.
      later(20_000);
      await (await replica(disposer('b'))).getPairingStatus('0'.repeat(32));
      expect(tried).toEqual(['a']);

      mailServerUp = true;
      later(60_000);
      await (await replica(disposer('b'))).getPairingStatus('0'.repeat(32));
      await vi.waitFor(async () => expect(await getStore().kv.get('pairing:disposals')).toBeNull());
      expect(tried).toEqual(['a', 'b']);
    });

    it('gives up on an app password that cannot be deleted, after a few tries', async () => {
      let tries = 0;
      const desktop = await replica(async () => { tries += 1; return false; });
      await desktop.stashGrant(APP_GRANT, OWNER);
      for (let hour = 0; hour < 9 * 24; hour++) {
        later(60 * 60_000);
        await desktop.getPairingStatus('0'.repeat(32));
      }
      await vi.waitFor(async () => expect(await getStore().kv.get('pairing:disposals')).toBeNull());
      expect(tries).toBeGreaterThan(3);
      expect(tries).toBeLessThan(15);
    });

    it('keeps an unreadable disposal list and refuses to stash an app password it could not list', async () => {
      await getStore().kv.set('pairing:disposals', 'not-sealed');
      const disposed: PairingGrant[] = [];
      const desktop = await replica((g) => disposed.push(g));
      await expect(desktop.stashGrant(APP_GRANT, OWNER)).rejects.toThrow('unreadable');
      expect(disposed).toEqual([APP_GRANT]);
      later(10 * 60_000);
      await desktop.getPairingStatus('0'.repeat(32));
      expect(await getStore().kv.get('pairing:disposals')).toBe('not-sealed');
    });

    it('retries a sign-out discard that hit an outage once the store is back', async () => {
      const desktop = await replica();
      const id = await desktop.stashGrant(GRANT, OWNER);
      const code = (await desktop.createPairingCode(id, OWNER, BASE))!;
      store.down = true;
      await expect(desktop.discardGrant(id)).rejects.toThrow('down');
      store.down = false;
      later(1000);
      // The next pairing request on that replica finishes the sign-out.
      await desktop.getPairingStatus('0'.repeat(32));
      expect(await (await replica()).redeemPairingCode(code.code)).toEqual({ ok: false, reason: 'expired' });
    });
  });
});

describe('impersonation tokens with a shared store', () => {
  // Without a shared state volume each replica knew only its own used
  // impersonation tokens (#1066): a captured hand-off link redeemed on A could
  // be redeemed again on B within its lifetime.

  let stateDir: string;
  let sharedDir: string;
  let store: ReturnType<typeof switchableSharedStore>;

  beforeEach(() => {
    stateDir = mkdtempSync(path.join(tmpdir(), 'bw-jti-a-'));
    sharedDir = mkdtempSync(path.join(tmpdir(), 'bw-jti-store-'));
    vi.stubEnv('ADMIN_STATE_DIR', stateDir);
    impersonationReplayCache.clear();
    resetLocalStoreForTests();
    store = switchableSharedStore({ sharedDir });
    setStoreForTests(store);
  });

  afterEach(() => {
    setStoreForTests(null);
    resetLocalStoreForTests();
    vi.unstubAllEnvs();
    rmSync(stateDir, { recursive: true, force: true });
    rmSync(sharedDir, { recursive: true, force: true });
    for (const dir of otherDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  const otherDirs: string[] = [];

  /** Another replica: its own state dir and nothing in its memory. */
  function otherReplica(): void {
    const dir = mkdtempSync(path.join(tmpdir(), 'bw-jti-b-'));
    otherDirs.push(dir);
    vi.stubEnv('ADMIN_STATE_DIR', dir);
    impersonationReplayCache.clear();
  }

  const now = Date.now();
  const exp = Math.floor(now / 1000) + 120;

  it('refuses on another replica a token used on this one', async () => {
    expect(await consumeImpersonationJti('jti-1', exp, now)).toBe(true);
    otherReplica();
    expect(await consumeImpersonationJti('jti-1', exp, now)).toBe(false);
    expect(await consumeImpersonationJti('jti-2', exp, now)).toBe(true);
  });

  it('lets exactly one of several replicas accept a token at once', async () => {
    const results = await Promise.all(
      Array.from({ length: 4 }, () => {
        otherReplica();
        return consumeImpersonationJti('jti-race', exp, now);
      }),
    );
    expect(results.filter(Boolean)).toHaveLength(1);
  });

  it('refuses the token while the store is down, without remembering it as used', async () => {
    store.down = true;
    await expect(consumeImpersonationJti('jti-down', exp, now)).rejects.toMatchObject({ name: 'ImpersonationReplayUnavailableError' });
    store.down = false;
    expect(await consumeImpersonationJti('jti-down', exp, now)).toBe(true);
    expect(await consumeImpersonationJti('jti-down', exp, now)).toBe(false);
  });

  it('keeps used tokens as expiring keys, not as documents of an ever-growing collection', async () => {
    const set = vi.spyOn(store.kv, 'set');
    expect(await consumeImpersonationJti('jti-kv', exp, now)).toBe(true);
    expect(set).toHaveBeenCalledWith(expect.stringMatching(/^imp-jti:[0-9a-f]{64}$/), '1', { ifAbsent: true, ttlMs: 420_000 });
    expect(readdirSync(sharedDir)).toEqual([]);
  });
});
