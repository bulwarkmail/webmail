import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The per-IP key is X-Forwarded-For, which a client writes itself when the
// app is reachable without a reverse proxy: a fresh forged address used to
// mean a fresh bucket of five guesses, without end.

async function load() {
  vi.resetModules();
  // The counters live in the store on globalThis now, not in the module.
  (await import('@/lib/shared-store/local')).resetLocalStoreForTests();
  return import('@/lib/admin/rate-limit');
}

describe('admin login rate limit', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('stops rotating forged addresses at the global ceiling', async () => {
    const { checkRateLimit } = await load();
    let allowed = 0;
    for (let i = 0; i < 200; i++) {
      if ((await checkRateLimit(`198.51.100.${i}`)).allowed) allowed++;
    }
    expect(allowed).toBe(50);
    expect((await checkRateLimit('192.0.2.77')).allowed).toBe(false);
  });

  it('opens again after the window', async () => {
    const { checkRateLimit } = await load();
    for (let i = 0; i < 60; i++) await checkRateLimit(`198.51.100.${i}`);
    vi.advanceTimersByTime(15 * 60 * 1000 + 1);
    expect((await checkRateLimit('192.0.2.77')).allowed).toBe(true);
  });

  it('counts an IPv6 /64 as one client', async () => {
    const { checkRateLimit } = await load();
    for (let i = 1; i <= 5; i++) expect((await checkRateLimit(`2001:db8:1:2::${i}`)).allowed).toBe(true);
    expect((await checkRateLimit('2001:db8:1:2::99')).allowed).toBe(false);
    expect((await checkRateLimit('2001:db8:1:3::1')).allowed).toBe(true);
  });

  it('caps IPv6 admin sign-ins at 10 per /56 and 20 per /48 while leaving neighbours and IPv4 untouched', async () => {
    const { checkRateLimit, reservePasswordTry } = await load();
    for (let i = 0; i < 10; i++) {
      expect((await checkRateLimit(`2001:db8:10:${i.toString(16)}::1`)).allowed).toBe(true);
    }
    expect((await checkRateLimit('2001:db8:10:ff::1')).allowed).toBe(false);
    // Neighbour in the next /56 gets 10 more, filling the /48 at 20.
    for (let i = 0; i < 10; i++) {
      expect((await checkRateLimit(`2001:db8:10:${(0x100 + i).toString(16)}::1`)).allowed).toBe(true);
    }
    expect((await checkRateLimit('2001:db8:10:200::1')).allowed).toBe(false);
    // Neighbour outside the /48 still gets in.
    expect((await checkRateLimit('2001:db8:11:0::1')).allowed).toBe(true);

    // Password change without a device cookie shares the same stepped /56 and /48 counters.
    const blocked = await reservePasswordTry({ deviceId: null, ip: '2001:db8:10:300::1' }, 'admin-1');
    expect(blocked.allowed).toBe(false);
    // A right password refunds only itself and does not reset prior failures of the wider network.
    for (let i = 0; i < 9; i++) {
      expect((await checkRateLimit(`2001:db8:12:${i.toString(16)}::1`)).allowed).toBe(true);
    }
    const ok = await reservePasswordTry({ deviceId: null, ip: '2001:db8:12:20::1' }, 'admin-2');
    expect(ok.allowed).toBe(true);
    if (ok.allowed) await ok.right();
    expect((await checkRateLimit('2001:db8:12:21::1')).allowed).toBe(true);
    expect((await checkRateLimit('2001:db8:12:22::1')).allowed).toBe(false);

    // IPv4 stays 5 per address.
    for (let i = 0; i < 5; i++) expect((await checkRateLimit('203.0.113.1')).allowed).toBe(true);
    expect((await checkRateLimit('203.0.113.1')).allowed).toBe(false);
    expect((await checkRateLimit('203.0.113.2')).allowed).toBe(true);
  });
});
