// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/logger', () => ({
  logger: { warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));

import type * as VerifyBudget from '@/lib/auth/verify-budget';

// Only wrong passwords spend the sign-in budget. A check still running has not
// failed yet, so several people behind one address signing in at the same
// moment don't use up each other's five tries (#2518).

const T0 = 1_800_000_000_000;
const WINDOW_MS = 15 * 60 * 1000;

let budget: typeof VerifyBudget;

beforeEach(async () => {
  vi.resetModules();
  budget = await import('@/lib/auth/verify-budget');
});

describe('the failure budget', () => {
  it('does not count right sign-ins still in flight', async () => {
    const client = '198.51.100.10';
    const inFlight = [];
    for (let i = 0; i < 8; i++) {
      const attempt = await budget.reserveLoginAttempt(client, T0);
      expect(attempt).not.toBeNull();
      inFlight.push(attempt!);
    }
    // None of the eight has failed: a ninth is still admitted.
    const ninth = await budget.reserveLoginAttempt(client, T0);
    expect(ninth).not.toBeNull();
    for (const attempt of inFlight) await attempt.refund();
    await ninth!.refund();
    // And their successes leave all five failures free.
    for (let i = 0; i < 5; i++) {
      const attempt = await budget.reserveLoginAttempt(client, T0);
      expect(attempt).not.toBeNull();
      await attempt!.fail(T0);
    }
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
    // Two wrong ones spent two tries; the three right ones spent nothing.
    for (let i = 0; i < 3; i++) {
      const attempt = await budget.reserveLoginAttempt(client, T0);
      expect(attempt).not.toBeNull();
      await attempt!.fail(T0);
    }
    expect(await budget.reserveLoginAttempt(client, T0)).toBeNull();
    // Another address behind the same moments is untouched.
    expect(await budget.reserveLoginAttempt('198.51.100.13', T0)).not.toBeNull();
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

  it('holds the pre-check ceiling of 30 only for probes that fail', async () => {
    const inFlight = [];
    for (let i = 0; i < 35; i++) {
      const attempt = await budget.reserveVerifyProbe(`203.0.113.${i}`, T0);
      expect(attempt).not.toBeNull();
      inFlight.push(attempt!);
    }
    for (const attempt of inFlight) await attempt.refund();

    for (let i = 0; i < 30; i++) {
      const attempt = await budget.reserveVerifyProbe(`198.51.100.${i}`, T0);
      expect(attempt).not.toBeNull();
      await attempt!.fail(T0);
    }
    expect(await budget.reserveVerifyProbe('203.0.113.200', T0)).toBeNull();
  });
});
