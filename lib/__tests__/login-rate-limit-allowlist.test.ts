import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as VerifyBudget from '@/lib/auth/verify-budget';
import { setStoreForTests } from '@/lib/shared-store';
import { StoreUnavailableError } from '@/lib/shared-store/types';
import { switchableSharedStore } from './helpers/shared-store-down';

/**
 * Everyone behind one NAT address shares the sign-in failure budget, so the
 * networks an admin puts on LOGIN_RATE_LIMIT_ALLOWLIST skip it. The list
 * decides who may try passwords without a cap, so it must match exactly the
 * networks it names and ignore anything it cannot use.
 */

const warn = vi.fn();
vi.mock('@/lib/logger', () => ({
  logger: { warn: (...args: unknown[]) => warn(...args), error: vi.fn(), debug: vi.fn(), info: vi.fn() },
}));

let budget: typeof VerifyBudget;

beforeEach(async () => {
  warn.mockClear();
  vi.resetModules();
  budget = await import('@/lib/auth/verify-budget');
});

afterEach(() => {
  vi.unstubAllEnvs();
});

const allow = (list: string) => vi.stubEnv('LOGIN_RATE_LIMIT_ALLOWLIST', list);
const exempt = (client: string) => budget.isExemptFromLoginBudget(client);

describe('LOGIN_RATE_LIMIT_ALLOWLIST', () => {
  it('exempts nobody when unset or empty', () => {
    expect(process.env.LOGIN_RATE_LIMIT_ALLOWLIST).toBeUndefined();
    expect(exempt('203.0.113.10')).toBe(false);
    allow(' , ');
    expect(exempt('203.0.113.10')).toBe(false);
    expect(warn).not.toHaveBeenCalled();
  });

  it('matches a single address exactly', () => {
    allow('203.0.113.10');
    expect(exempt('203.0.113.10')).toBe(true);
    expect(exempt('203.0.113.11')).toBe(false);
    expect(exempt('203.0.113.1')).toBe(false);
  });

  it('matches an IPv4 range up to its boundaries', () => {
    allow('198.51.100.0/24');
    expect(exempt('198.51.100.0')).toBe(true);
    expect(exempt('198.51.100.255')).toBe(true);
    expect(exempt('198.51.99.255')).toBe(false);
    expect(exempt('198.51.101.0')).toBe(false);
  });

  it('reads a range written with host bits as its network', () => {
    allow('198.51.100.77/30');
    expect(exempt('198.51.100.76')).toBe(true);
    expect(exempt('198.51.100.79')).toBe(true);
    expect(exempt('198.51.100.75')).toBe(false);
    expect(exempt('198.51.100.80')).toBe(false);
  });

  it('matches an IPv6 range in any spelling', () => {
    allow('2001:db8:1::/48');
    expect(exempt('2001:db8:1::7')).toBe(true);
    expect(exempt('2001:0DB8:0001:FFFF::1')).toBe(true);
    expect(exempt('2001:db8:2::7')).toBe(false);
  });

  it('treats an IPv4-mapped client as its IPv4 address', () => {
    allow('198.51.100.0/24');
    expect(exempt('::ffff:198.51.100.9')).toBe(true);
    expect(exempt('::ffff:c633:6409')).toBe(true);
    expect(exempt('0000:0000:0000:0000:0000:ffff:198.51.100.9')).toBe(true);
    expect(exempt('::ffff:198.51.101.9')).toBe(false);
  });

  it('matches each family only against entries of its own family', () => {
    allow('::/0');
    expect(exempt('2001:db8::1')).toBe(true);
    expect(exempt('198.51.100.9')).toBe(false);
    expect(exempt('::ffff:198.51.100.9')).toBe(false);
    expect(exempt('0.0.0.0')).toBe(false);
    allow('0.0.0.0/0');
    expect(exempt('198.51.100.9')).toBe(true);
    expect(exempt('::ffff:198.51.100.9')).toBe(true);
    expect(exempt('2001:db8::1')).toBe(false);
  });

  it('takes commas, spaces and newlines as separators', () => {
    allow('203.0.113.10,198.51.100.0/24\n2001:db8::/32   192.0.2.7');
    for (const client of ['203.0.113.10', '198.51.100.20', '2001:db8::5', '192.0.2.7']) {
      expect(exempt(client)).toBe(true);
    }
    expect(warn).not.toHaveBeenCalled();
  });

  it('ignores and logs entries it cannot use, and keeps the rest', () => {
    allow([
      'office.example.com',
      '198.51.100.0/33',
      '2001:db8::/129',
      '203.0.113.0/-1',
      '203.0.113.0/x',
      '203.0.113.0/',
      '198.51.100.0/024',
      '0.0.0.0/00',
      '192.0.002.1',
      '[2001:db8::]/32',
      'fe80::1%eth0',
      '::ffff:198.51.100.0/120',
      '203.0.113.10',
    ].join(','));
    expect(exempt('203.0.113.10')).toBe(true);
    for (const client of ['198.51.100.1', '::ffff:198.51.100.1', '2001:db8::1', '203.0.113.11', '192.0.2.1', 'fe80::1', '0.0.0.0']) {
      expect(exempt(client)).toBe(false);
    }
    // Once per entry, not once per sign-in.
    expect(warn).toHaveBeenCalledTimes(12);
  });

  it('never exempts a client key that is not an address', () => {
    allow('0.0.0.0/0, ::/0');
    expect(exempt('203.0.113.10')).toBe(true);
    expect(exempt('2001:db8::1')).toBe(true);
    for (const client of ['', 'unknown', '203.0.113.10, 198.51.100.1', '203.0.113.010', '[2001:db8::1]', '203.0.113.10:443', 'evil\u0000']) {
      expect(exempt(client)).toBe(false);
    }
  });

  it('refuses a client key with a zone id', () => {
    allow('192.0.2.1, fe80::/10');
    // Node cuts the address in front of a zone id to 39 characters, which
    // would turn this one into ::ffff:192.0.2.1.
    expect(exempt('0000:0000:0000:0000:0000:ffff:192.0.2.10%x')).toBe(false);
    expect(exempt('fe80::1%eth0')).toBe(false);
    expect(exempt('0000:0000:0000:0000:0000:ffff:192.0.2.10')).toBe(false);
    expect(exempt('0000:0000:0000:0000:0000:ffff:192.0.2.1')).toBe(true);
    expect(exempt('fe80::1')).toBe(true);
  });

  it('follows a change of the variable', () => {
    allow('203.0.113.0/24');
    expect(exempt('203.0.113.10')).toBe(true);
    allow('198.51.100.0/24');
    expect(exempt('203.0.113.10')).toBe(false);
    expect(exempt('198.51.100.10')).toBe(true);
  });
});

describe('reserveLoginAttempt with LOGIN_RATE_LIMIT_ALLOWLIST', () => {
  it('spends no budget for an allowlisted client and still caps everyone else', async () => {
    allow('203.0.113.0/24');
    for (let i = 0; i < 50; i++) {
      const attempt = await budget.reserveLoginAttempt('203.0.113.10');
      expect(attempt).not.toBeNull();
      await attempt!.fail();
    }
    for (let i = 0; i < 5; i++) {
      const attempt = await budget.reserveLoginAttempt('198.51.100.7');
      expect(attempt).not.toBeNull();
      await attempt!.fail();
    }
    expect(await budget.reserveLoginAttempt('198.51.100.7')).toBeNull();
  });

  it('caps a client again as soon as its network leaves the list', async () => {
    allow('203.0.113.0/24');
    for (let i = 0; i < 10; i++) {
      const attempt = await budget.reserveLoginAttempt('203.0.113.10');
      await attempt!.fail();
    }
    allow('');
    for (let i = 0; i < 5; i++) {
      const attempt = await budget.reserveLoginAttempt('203.0.113.10');
      expect(attempt).not.toBeNull();
      await attempt!.fail();
    }
    expect(await budget.reserveLoginAttempt('203.0.113.10')).toBeNull();
  });
});

describe('reserveLoginAttempt with LOGIN_RATE_LIMIT_ALLOWLIST and a shared store', () => {
  let store: ReturnType<typeof switchableSharedStore>;

  beforeEach(() => {
    store = switchableSharedStore();
    setStoreForTests(store);
  });

  afterEach(() => {
    setStoreForTests(null);
  });

  it('spends no shared budget for an allowlisted client and still caps everyone else', async () => {
    allow('203.0.113.0/24');
    for (let i = 0; i < 50; i++) {
      const attempt = await budget.reserveLoginAttempt('203.0.113.10');
      expect(attempt).not.toBeNull();
      await attempt!.fail();
    }
    for (let i = 0; i < 5; i++) {
      const attempt = await budget.reserveLoginAttempt('198.51.100.7');
      expect(attempt).not.toBeNull();
      await attempt!.fail();
    }
    expect(await budget.reserveLoginAttempt('198.51.100.7')).toBeNull();
  });

  it('needs the store only for clients outside the list', async () => {
    allow('203.0.113.0/24');
    store.down = true;
    const allowed = await budget.reserveLoginAttempt('203.0.113.10');
    expect(allowed).not.toBeNull();
    await allowed!.fail();
    await expect(budget.reserveLoginAttempt('198.51.100.7')).rejects.toBeInstanceOf(StoreUnavailableError);
  });
});

describe('the address a sign-in is counted by', () => {
  it('counts an IPv6 /64 as one client and exempts by the full address', async () => {
    for (let i = 1; i <= 5; i++) {
      const attempt = await budget.reserveLoginAttempt(`2001:db8:1:2::${i}`);
      expect(attempt).not.toBeNull();
      await attempt!.fail();
    }
    expect(await budget.reserveLoginAttempt('2001:db8:1:2:aaaa:bbbb:cccc:dddd')).toBeNull();
    expect(await budget.reserveLoginAttempt('[2001:db8:1:2::7]')).toBeNull();
    const elsewhere = await budget.reserveLoginAttempt('2001:db8:1:3::1');
    expect(elsewhere).not.toBeNull();
    await elsewhere!.refund();
    allow('2001:db8:1:2::9');
    const allowed = await budget.reserveLoginAttempt('2001:db8:1:2::9');
    expect(allowed).not.toBeNull();
    await allowed!.refund();
  });

  it('caps mail sign-in failures at 20 per /56 and 40 per /48 while leaving neighbours and IPv4 untouched', async () => {
    // 20 across distinct /64s of 2001:db8:10:0::/56.
    for (let i = 0; i < 20; i++) {
      expect(await budget.reserveLoginAttempt(`2001:db8:10:${i.toString(16)}::1`)).not.toBeNull();
    }
    expect(await budget.reserveLoginAttempt('2001:db8:10:ff::1')).toBeNull();
    // Next /56 inside the same /48 still gets in.
    expect(await budget.reserveLoginAttempt('2001:db8:10:100::1')).not.toBeNull();

    // 40 across distinct /56s of 2001:db8:11::/48.
    for (let i = 0; i < 40; i++) {
      expect(await budget.reserveLoginAttempt(`2001:db8:11:${(i * 0x100).toString(16)}::1`)).not.toBeNull();
    }
    expect(await budget.reserveLoginAttempt('2001:db8:11:fe00::1')).toBeNull();
    // Neighbour outside the /48 still gets in.
    expect(await budget.reserveLoginAttempt('2001:db8:12:0::1')).not.toBeNull();

    // A right password refunds only itself and never resets prior failures of the wider network.
    for (let i = 0; i < 19; i++) {
      expect(await budget.reserveLoginAttempt(`2001:db8:13:${i.toString(16)}::1`)).not.toBeNull();
    }
    const ok = await budget.reserveLoginAttempt('2001:db8:13:20::1');
    expect(ok).not.toBeNull();
    await ok!.refund();
    expect(await budget.reserveLoginAttempt('2001:db8:13:21::1')).not.toBeNull();
    expect(await budget.reserveLoginAttempt('2001:db8:13:22::1')).toBeNull();

    // An allowlisted network passes even when its /56 and /48 are already full.
    allow('2001:db8:11:fe00::/56');
    expect(await budget.reserveLoginAttempt('2001:db8:11:fe00::1')).not.toBeNull();
    expect(await budget.reserveLoginAttempt('2001:db8:11:fd00::1')).toBeNull();

    // IPv4 stays per address (5 per address, neighbours in the same /24 unaffected).
    for (let i = 0; i < 5; i++) await (await budget.reserveLoginAttempt('198.51.100.1'))!.fail();
    expect(await budget.reserveLoginAttempt('198.51.100.1')).toBeNull();
    expect(await budget.reserveLoginAttempt('198.51.100.2')).not.toBeNull();
  });

  it('uses twice and four times the /64 limit only for budgets that opt into wider steps', async () => {
    // verifyBudget opts into widerMax: 5 / 10 / 20 (global 30).
    for (let i = 0; i < 10; i++) {
      expect(await budget.reserveVerifyProbe(`2001:db8:20:${i.toString(16)}::1`)).not.toBeNull();
    }
    expect(await budget.reserveVerifyProbe('2001:db8:20:ff::1')).toBeNull();
    // Next /56 in the same /48 gets 10 more, taking the /48 to 20.
    for (let i = 0; i < 10; i++) {
      expect(await budget.reserveVerifyProbe(`2001:db8:20:${(0x100 + i).toString(16)}::1`)).not.toBeNull();
    }
    expect(await budget.reserveVerifyProbe('2001:db8:20:200::1')).toBeNull();
    // Neighbour outside the /48 still gets in (global is 20 < 30).
    expect(await budget.reserveVerifyProbe('2001:db8:21:0::1')).not.toBeNull();

    // A budget without widerMax (ordinary use, no refund on success) stays on /64 only.
    const ordinary = budget.createFailureBudget({ name: 'ordinary-use', clientMax: 5, globalMax: Infinity });
    for (let i = 0; i < 50; i++) {
      expect(await ordinary.reserve(`2001:db8:22:${i.toString(16)}::1`)).not.toBeNull();
    }
    const handoff = await import('@/lib/auth/handoff-store');
    for (let i = 0; i < 50; i++) {
      expect(await handoff.reserveHandoffCreate(`2001:db8:23:${i.toString(16)}::1`)).toBe(true);
    }
    // Hand-off redeem gives right ones back: 10 / 40 / 80, so one /64 can't use up its /56.
    const burst = await Promise.all(Array.from({ length: 30 }, () => handoff.reserveHandoffRedeem('2001:db8:25::1')));
    for (const attempt of burst) await attempt?.fail();
    expect(await handoff.reserveHandoffRedeem('2001:db8:25::1')).toBeNull();
    expect(await handoff.reserveHandoffRedeem('2001:db8:25:1::1')).not.toBeNull();
    for (let i = 0; i < 40; i++) {
      expect(await handoff.reserveHandoffRedeem(`2001:db8:24:${i.toString(16)}::1`)).not.toBeNull();
    }
    expect(await handoff.reserveHandoffRedeem('2001:db8:24:ff::1')).toBeNull();
    expect(await handoff.reserveHandoffRedeem('2001:db8:24:100::1')).not.toBeNull();
  });

  it('counts wrong passwords and running checks of an IPv6 network together, whatever the order', async () => {
    const at = (i: number) => `2001:db8:40:${i.toString(16)}::1`;
    // One wrong password from each of 15 subnets leaves the /56 room for five checks at once.
    for (let i = 0; i < 15; i++) await (await budget.reserveLoginAttempt(at(i)))!.fail();
    const running = await Promise.all(Array.from({ length: 12 }, (_, i) => budget.reserveLoginAttempt(at(0x20 + i))));
    expect(running.filter(Boolean)).toHaveLength(5);
    // Right ones make room again, wrong ones don't.
    await running[0]!.refund();
    await running[1]!.fail();
    expect(await budget.reserveLoginAttempt(at(0x40))).not.toBeNull();
    expect(await budget.reserveLoginAttempt(at(0x41))).toBeNull();
    // Several people behind one address of a quiet network still sign in at the same moment.
    const office = await Promise.all(Array.from({ length: 11 }, () => budget.reserveLoginAttempt('2001:db8:41::1')));
    expect(office.filter(Boolean)).toHaveLength(10);
  });
});
