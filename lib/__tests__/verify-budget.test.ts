// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));

import type * as VerifyBudget from '@/lib/auth/verify-budget';

// Only wrong passwords spend the sign-in budget. A check still running has not
// failed yet, so several people behind one address signing in at the same
// moment don't use up each other's five tries (#2518). In-flight checks are
// still capped, so a parallel burst of wrong passwords is bounded.

const T0 = 1_800_000_000_000;
const WINDOW_MS = 15 * 60 * 1000;
const IN_FLIGHT_CAP = 10; // twice the five-failure limit

let budget: typeof VerifyBudget;

beforeEach(async () => {
  vi.resetModules();
  budget = await import('@/lib/auth/verify-budget');
});

describe('the failure budget', () => {
  it('admits right sign-ins in flight up to the cap and frees their slots when they settle', async () => {
    const client = '198.51.100.10';
    const inFlight = [];
    for (let i = 0; i < IN_FLIGHT_CAP; i++) {
      const attempt = await budget.reserveLoginAttempt(client, T0);
      expect(attempt).not.toBeNull();
      inFlight.push(attempt!);
    }
    // A full in-flight set refuses another check at admission.
    expect(await budget.reserveLoginAttempt(client, T0)).toBeNull();

    // One turns out right: its slot frees, and no failure was counted.
    await inFlight[0]!.refund();
    await inFlight[0]!.refund();
    const freed = await budget.reserveLoginAttempt(client, T0);
    expect(freed).not.toBeNull();
    expect(await budget.reserveLoginAttempt(client, T0)).toBeNull();
    for (const attempt of inFlight.slice(1)) await attempt.refund();
    await freed!.refund();

    // All their successes leave all five failures free.
    for (let i = 0; i < 5; i++) {
      const attempt = await budget.reserveLoginAttempt(client, T0);
      expect(attempt).not.toBeNull();
      await attempt!.fail(T0);
    }
    expect(await budget.reserveLoginAttempt(client, T0)).toBeNull();
  });

  it('bounds a parallel burst of wrong passwords at the in-flight cap', async () => {
    const client = '198.51.100.20';
    const inFlight = [];
    for (let i = 0; i < IN_FLIGHT_CAP; i++) {
      const attempt = await budget.reserveLoginAttempt(client, T0);
      expect(attempt).not.toBeNull();
      inFlight.push(attempt!);
    }
    expect(await budget.reserveLoginAttempt(client, T0)).toBeNull();
    for (const attempt of inFlight) await attempt.fail(T0);
    // The burst counted; the client is over its five failures.
    expect(await budget.reserveLoginAttempt(client, T0)).toBeNull();
  });

  it('stops a client after five wrong passwords, and starts over in the next window', async () => {
    const client = '198.51.100.11';
    for (let i = 0; i < 5; i++) {
      const attempt = await budget.reserveLoginAttempt(client, T0);
      expect(attempt).not.toBeNull();
      await attempt!.fail(T0);
    }
    expect(await budget.reserveLoginAttempt(client, T0 + WINDOW_MS - 1)).toBeNull();
    const nextWindow = await budget.reserveLoginAttempt(client, T0 + WINDOW_MS);
    expect(nextWindow).not.toBeNull();
  });

  it('counts mixed right and wrong checks only for the wrong ones', async () => {
    const client = '198.51.100.12';
    const inFlight = await Promise.all(Array.from({ length: 6 }, () => budget.reserveLoginAttempt(client, T0)));
    expect(inFlight.every(Boolean)).toBe(true);
    await inFlight[0]!.fail(T0);
    await inFlight[1]!.fail(T0);
    await inFlight[2]!.refund();
    for (const attempt of inFlight.slice(3)) await attempt!.refund();
    // Two wrong ones spent two tries; the right ones spent nothing.
    for (let i = 0; i < 3; i++) {
      const attempt = await budget.reserveLoginAttempt(client, T0);
      expect(attempt).not.toBeNull();
      await attempt!.fail(T0);
    }
    expect(await budget.reserveLoginAttempt(client, T0)).toBeNull();
    // Another address behind the same moments is untouched.
    const other = await budget.reserveLoginAttempt('198.51.100.13', T0);
    expect(other).not.toBeNull();
    await other!.refund();
  });

  it('settles each attempt once, and a released attempt can not fail later', async () => {
    const client = '198.51.100.14';
    const wrong = (await budget.reserveLoginAttempt(client, T0))!;
    await wrong.fail(T0);
    await wrong.fail(T0);
    await wrong.refund();
    for (let i = 0; i < 4; i++) {
      const attempt = await budget.reserveLoginAttempt(client, T0);
      expect(attempt).not.toBeNull();
      await attempt!.fail(T0);
    }
    expect(await budget.reserveLoginAttempt(client, T0)).toBeNull();

    const other = '198.51.100.15';
    const right = (await budget.reserveLoginAttempt(other, T0))!;
    await right.refund();
    await right.fail(T0);
    for (let i = 0; i < 5; i++) {
      const attempt = await budget.reserveLoginAttempt(other, T0);
      expect(attempt).not.toBeNull();
      await attempt!.fail(T0);
    }
    expect(await budget.reserveLoginAttempt(other, T0)).toBeNull();
  });

  it('frees an in-flight slot once when an attempt settles', async () => {
    const client = '198.51.100.16';
    const inFlight = [];
    for (let i = 0; i < IN_FLIGHT_CAP; i++) {
      const attempt = await budget.reserveLoginAttempt(client, T0);
      expect(attempt).not.toBeNull();
      inFlight.push(attempt!);
    }
    const wrong = inFlight[0]!;
    await wrong.fail(T0);
    await wrong.fail(T0);
    await wrong.refund();
    // One slot was freed, not one per call: nine still run, and one failure
    // leaves room for eight.
    await inFlight[1]!.refund();
    expect(await budget.reserveLoginAttempt(client, T0)).toBeNull();
    await inFlight[2]!.refund();
    const freed = await budget.reserveLoginAttempt(client, T0);
    expect(freed).not.toBeNull();
    expect(await budget.reserveLoginAttempt(client, T0)).toBeNull();
    for (const attempt of inFlight.slice(3)) await attempt.refund();
    await freed!.refund();
    // The one wrong try was counted; four more are allowed.
    for (let i = 0; i < 4; i++) {
      const attempt = await budget.reserveLoginAttempt(client, T0);
      expect(attempt).not.toBeNull();
      await attempt!.fail(T0);
    }
    expect(await budget.reserveLoginAttempt(client, T0)).toBeNull();
  });

  it('clears in-flight slots when the window resets, without touching the next window', async () => {
    const client = '198.51.100.17';
    const old = [];
    for (let i = 0; i < IN_FLIGHT_CAP; i++) {
      const attempt = await budget.reserveLoginAttempt(client, T0);
      expect(attempt).not.toBeNull();
      old.push(attempt!);
    }
    expect(await budget.reserveLoginAttempt(client, T0)).toBeNull();
    const next = T0 + WINDOW_MS;
    const first = await budget.reserveLoginAttempt(client, next);
    expect(first).not.toBeNull();
    // A late settle of an old attempt doesn't free a slot in the new window.
    await old[0]!.refund();
    const rest = [];
    for (let i = 0; i < IN_FLIGHT_CAP - 1; i++) {
      const attempt = await budget.reserveLoginAttempt(client, next);
      expect(attempt).not.toBeNull();
      rest.push(attempt!);
    }
    expect(await budget.reserveLoginAttempt(client, next)).toBeNull();
    for (const attempt of rest) await attempt.refund();
    await first!.refund();
  });

  it('leaves room for two checks at once after four wrong passwords', async () => {
    const client = '198.51.100.18';
    for (let i = 0; i < 4; i++) await (await budget.reserveLoginAttempt(client, T0))!.fail(T0);
    const last = [await budget.reserveLoginAttempt(client, T0), await budget.reserveLoginAttempt(client, T0)];
    expect(last.every(Boolean)).toBe(true);
    expect(await budget.reserveLoginAttempt(client, T0)).toBeNull();
    // A right one among them still gets in.
    await last[0]!.refund();
    expect(await budget.reserveLoginAttempt(client, T0)).not.toBeNull();
  });

  it('counts running pre-checks and failures together against the ceiling', async () => {
    for (let i = 0; i < 20; i++) await (await budget.reserveVerifyProbe(`203.0.113.${i}`, T0))!.fail(T0);
    for (let i = 0; i < 10; i++) expect(await budget.reserveVerifyProbe(`198.51.100.${i}`, T0)).not.toBeNull();
    expect(await budget.reserveVerifyProbe('203.0.113.200', T0)).toBeNull();
  });

  it('holds the pre-check ceiling of 30 only for probes that fail', async () => {
    for (let i = 0; i < 35; i++) {
      const attempt = await budget.reserveVerifyProbe(`203.0.113.${i}`, T0);
      expect(attempt).not.toBeNull();
      await attempt!.refund();
    }
    for (let i = 0; i < 30; i++) {
      const attempt = await budget.reserveVerifyProbe(`198.51.100.${i}`, T0);
      expect(attempt).not.toBeNull();
      await attempt!.fail(T0);
    }
    expect(await budget.reserveVerifyProbe('203.0.113.200', T0)).toBeNull();
  });

  it('caps a verify probe burst per client and across all clients', async () => {
    const inFlight = [];
    for (let i = 0; i < IN_FLIGHT_CAP; i++) {
      const attempt = await budget.reserveVerifyProbe('203.0.113.10', T0);
      expect(attempt).not.toBeNull();
      inFlight.push(attempt!);
    }
    expect(await budget.reserveVerifyProbe('203.0.113.10', T0)).toBeNull();
    // The pre-check budget's global ceiling is also its global in-flight cap.
    for (let i = 0; i < 20; i++) {
      const attempt = await budget.reserveVerifyProbe(`203.0.113.${100 + i}`, T0);
      expect(attempt).not.toBeNull();
      inFlight.push(attempt!);
    }
    expect(await budget.reserveVerifyProbe('203.0.113.200', T0)).toBeNull();
    await inFlight[inFlight.length - 1]!.refund();
    const freed = await budget.reserveVerifyProbe('203.0.113.200', T0);
    expect(freed).not.toBeNull();
    await freed!.refund();
    for (const attempt of inFlight.slice(0, -1)) await attempt.refund();
  });
});
