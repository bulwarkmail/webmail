/**
 * Budget for the unauthenticated login pre-check (/api/auth/verify).
 *
 * Every probe that route sends reaches the JMAP server from this server's
 * address. Without a limit anyone could use it as a password oracle, and
 * enough wrong passwords would trip the JMAP server's authentication
 * limiter (Stalwart's fail2ban) against the webmail's own address, locking
 * out every user at once. Only a wrong password counts, once the server has
 * refused it. A check still in flight has not failed yet, so several people
 * behind one address signing in at the same moment don't use up each other's
 * budget (#2518). Checks in flight are capped too, and the room shrinks with
 * every wrong password (IN_FLIGHT_PER_FAILURE), so a parallel burst of wrong
 * ones ends as well. A settled check frees its slot.
 *
 * Over budget the route answers `inconclusive`: the browser then probes the
 * JMAP server itself, from its own address, exactly as it did before the
 * pre-check existed.
 *
 * With a shared store (#1066) the counts live there, so every replica spends
 * the same budget. If the store can't be reached, `reserve` throws
 * StoreUnavailableError and the caller refuses the attempt.
 */

import { createHash } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import { getStore, isSharedMode, type CounterLimit } from '@/lib/shared-store';
import { logger } from '@/lib/logger';
import { addressLimitKey, addressLimitSteps, parseV6Groups } from '@/lib/security/ip-ranges';

const WINDOW_MS = 15 * 60 * 1000;
const CLIENT_MAX_FAILURES = 5;
/**
 * The client key comes from X-Forwarded-For, which a client can write itself
 * when nothing sits in front of the app, so there is a ceiling across all
 * clients too.
 */
const GLOBAL_MAX_FAILURES = 30;
const MAX_TRACKED_CLIENTS = 10_000;
/**
 * Checks a client may have in flight for each failure it has left. With five
 * failures that is ten at once, enough for several people behind one address
 * (#2518), and two after four wrong passwords. So one client causes at most
 * ten wrong passwords per window, however many it sends at once. Stalwart bans
 * an address after 100 a day by default, until someone lifts the ban.
 */
const IN_FLIGHT_PER_FAILURE = 2;

interface Budget {
  used: number;
  resetAt: number;
}

export interface FailureBudgetOptions {
  /** Names this budget's counters in the shared store. */
  name: string;
  /** Failures one client (an IPv4 address, an IPv6 /64) may cause per window. */
  clientMax: number;
  /**
   * The same for the /56 and the /48 an IPv6 client is in: a subscriber often
   * has all of one. Only for a limit that gives right ones back, so ordinary
   * use across a company's network isn't held back. Without it, IPv6 counts by
   * /64 alone.
   */
  widerMax?: readonly [number, number];
  /** Failures all clients together may cause per window; `Infinity` for no ceiling. */
  globalMax: number;
  windowMs?: number;
}

/** Gives a reserved attempt back. Never throws; calling it twice refunds once. */
export type BudgetRefund = () => Promise<void>;

/**
 * One credential check admitted without spending the budget. It holds an
 * in-flight slot from `attempt()` until it settles. Settle it once:
 * `refund()` when the credentials were right (or the answer says nothing about
 * them), `fail()` when they were wrong. Both are idempotent; only the first
 * call has an effect, and neither throws.
 */
export interface BudgetAttempt {
  refund(): Promise<void>;
  /** Counts this check as a failed credential, in the window at `now`. */
  fail(now?: number): Promise<void>;
}

export interface FailureBudget {
  /**
   * Reserve one attempt for `client`, an address counted by addressLimitKey
   * (an IPv6 one with its whole /64) and its `widerMax` networks, for a limit
   * where every try counts until refunded. Resolves to null when the client or the whole
   * server is over budget; otherwise to a function that refunds the attempt.
   * Rejects with StoreUnavailableError when the shared store is down.
   */
  reserve(client: string, now?: number): Promise<BudgetRefund | null>;
  /**
   * Admit one credential check for `client`, an address counted by
   * addressLimitKey (an IPv6 one with its whole /64) and its `widerMax`
   * networks, without counting it as a failure yet. Resolves to null when the
   * client has no room left for another check in flight, or when the failures
   * and running checks of a wider network or of all clients reach their limit;
   * otherwise to an attempt that holds an in-flight
   * slot until it settles (see BudgetAttempt). Rejects with
   * StoreUnavailableError when the shared store is down.
   */
  attempt(client: string, now?: number): Promise<BudgetAttempt | null>;
}

/** A client address as a counter key: as it is when it's short and printable, else hashed. */
export function clientKey(client: string): string {
  return /^[\x21-\x7e]{1,128}$/.test(client) ? client : `h:${createHash('sha256').update(client).digest('base64url')}`;
}

export function createFailureBudget(options: FailureBudgetOptions): FailureBudget {
  const windowMs = options.windowMs ?? WINDOW_MS;
  /** What each key of `keysOf` may fail, narrowest first. */
  const maxes: readonly number[] = [options.clientMax, ...(options.widerMax ?? [])];
  // Maps of their own for each: new /64s can't push out a live /56 or /48.
  const failures = maxes.map(() => new Map<string, Budget>());
  const inFlight = maxes.map(() => new Map<string, Budget>());
  let global: Budget = { used: 0, resetAt: 0 };
  let globalInFlight: Budget = { used: 0, resetAt: 0 };

  /** The client and, with `widerMax`, the wider networks it is in. */
  function keysOf(client: string): string[] {
    return options.widerMax ? addressLimitSteps(client) : [addressLimitKey(client)];
  }

  function fresh(budget: Budget | undefined, now: number): Budget {
    return budget && budget.resetAt > now ? budget : { used: 0, resetAt: now + windowMs };
  }

  function pruneMap(map: Map<string, Budget>, now: number): void {
    for (const [key, budget] of map) {
      if (budget.resetAt <= now) map.delete(key);
    }
    // Still full of live windows: drop the oldest.
    while (map.size >= MAX_TRACKED_CLIENTS) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  /** One more in the window of each key, at its place in `maps`. Answers the windows it went into. */
  function countIn(maps: Map<string, Budget>[], keys: string[], now: number): Budget[] {
    return keys.map((key, i) => {
      if (!maps[i].has(key)) pruneMap(maps[i], now);
      const budget = fresh(maps[i].get(key), now);
      budget.used++;
      maps[i].set(key, budget);
      return budget;
    });
  }

  function giveBack(budgets: Budget[]): void {
    for (const budget of budgets) budget.used = Math.max(0, budget.used - 1);
  }

  // One process: today's in-memory windows.
  function reserveLocal(keys: string[], now: number): BudgetRefund | null {
    if (countAt(global, now) >= options.globalMax || keys.some((key, i) => countAt(failures[i].get(key), now) >= maxes[i])) return null;

    global = fresh(global, now);
    global.used++;
    const counted = [...countIn(failures, keys, now), global];
    let refunded = false;
    return async () => {
      if (refunded) return;
      refunded = true;
      giveBack(counted);
    };
  }

  function counterLimits(keys: string[]): CounterLimit[] {
    const limits: CounterLimit[] = keys.map((key, i) => ({ key: `budget:${options.name}:client:${clientKey(key)}`, max: maxes[i], windowMs }));
    if (Number.isFinite(options.globalMax)) {
      limits.push({ key: `budget:${options.name}:all`, max: options.globalMax, windowMs });
    }
    return limits;
  }

  // Several replicas: one atomic reservation over the client's, its wider
  // networks' and the global counter; a refused attempt counts nowhere.
  async function reserveShared(keys: string[], now: number): Promise<BudgetRefund | null> {
    const limits = counterLimits(keys);
    const store = getStore();
    const result = await store.counters.reserve(limits, now);
    if (!result.ok) return null;
    let refunded = false;
    return async () => {
      if (refunded) return;
      refunded = true;
      try {
        // Only from the windows the attempt was counted in.
        await store.counters.refund(limits.map((limit, i) => ({ key: limit.key, resetAt: result.resetAts[i] })), now);
      } catch (error) {
        // The attempt stays counted: the safe side.
        logger.warn('Could not refund a sign-in attempt', {
          budget: options.name,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    };
  }

  /** What may run at once without a failure so far (see hasRoom). */
  function inFlightLimits(keys: string[]): CounterLimit[] {
    const limits: CounterLimit[] = keys.map((key, i) => ({
      key: `budget:${options.name}:inflight:client:${clientKey(key)}`,
      max: i === 0 ? maxes[0] * IN_FLIGHT_PER_FAILURE : maxes[i],
      windowMs,
    }));
    if (Number.isFinite(options.globalMax)) {
      limits.push({ key: `budget:${options.name}:inflight:all`, max: options.globalMax, windowMs });
    }
    return limits;
  }

  /** The limits of `keys` and of all clients, in the order of counterLimits. */
  const limitsOf = (keys: string[]) => counterLimits(keys).map(({ max }) => max);

  /**
   * Whether the `running` checks, the new one included, fit beside the failures
   * so far, each in the order of `limits`. Only the client itself gets the
   * extra room for people who sign in at the same moment; for its wider
   * networks and all clients a running check counts like a failure.
   */
  function hasRoom(limits: number[], failed: number[], running: number[]): boolean {
    return limits.every((max, i) => (i === 0 ? running[0] <= (max - failed[0]) * IN_FLIGHT_PER_FAILURE : failed[i] + running[i] <= max));
  }

  function countAt(budget: Budget | undefined, now: number): number {
    return budget && budget.resetAt > now ? budget.used : 0;
  }

  function attemptLocal(keys: string[], now: number): BudgetAttempt | null {
    const countsOf = (maps: Map<string, Budget>[], all: Budget) => [...keys.map((key, i) => countAt(maps[i].get(key), now)), countAt(all, now)];
    const running = countsOf(inFlight, globalInFlight).map((count) => count + 1);
    if (!hasRoom(limitsOf(keys), countsOf(failures, global), running)) return null;

    // The in-flight window lives as long as the failure window; a crashed
    // process's slots clear when it resets.
    globalInFlight = fresh(globalInFlight, now);
    globalInFlight.used++;
    const slots = [...countIn(inFlight, keys, now), globalInFlight];
    let settled = false;
    return {
      async refund() {
        if (settled) return;
        settled = true;
        giveBack(slots);
      },
      async fail(at = Date.now()) {
        if (settled) return;
        settled = true;
        giveBack(slots);
        global = fresh(global, at);
        global.used++;
        countIn(failures, keys, at);
      },
    };
  }

  // Several replicas: the in-flight slot comes first, then the failures are
  // read, and fail() counts before it frees the slot. A check that gets a freed
  // slot therefore always sees the failure of the one before it. Two that
  // arrive together for the last slot may both be refused: the safe side.
  async function attemptShared(keys: string[], now: number): Promise<BudgetAttempt | null> {
    const limits = counterLimits(keys);
    const store = getStore();
    const slots = inFlightLimits(keys);
    const booking = await store.counters.reserve(slots, now);
    if (!booking.ok) return null;
    let settled = false;
    const release = async (at: number) => {
      try {
        // Only from the windows the slot was reserved in.
        await store.counters.refund(slots.map((limit, i) => ({ key: limit.key, resetAt: booking.resetAts[i] })), at);
      } catch (error) {
        // The slot stays held until its window resets: the safe side.
        logger.warn('Could not release an in-flight sign-in attempt', {
          budget: options.name,
          error: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    };
    let counts: Awaited<ReturnType<typeof store.counters.get>>[];
    try {
      counts = await Promise.all(limits.map((limit) => store.counters.get(limit.key, now)));
    } catch (error) {
      await release(now);
      throw error;
    }
    if (!hasRoom(limitsOf(keys), counts.map((entry) => entry?.count ?? 0), booking.counts)) {
      await release(now);
      return null;
    }
    return {
      async refund() {
        if (settled) return;
        settled = true;
        await release(now);
      },
      async fail(at = Date.now()) {
        if (settled) return;
        settled = true;
        try {
          await Promise.all(limits.map((limit) => store.counters.hit(limit.key, limit.windowMs, at)));
        } catch (error) {
          // Not counted: the slot stays held until its window resets instead.
          logger.warn('Could not count a failed sign-in attempt', {
            budget: options.name,
            error: error instanceof Error ? error.message : 'Unknown error',
          });
          return;
        }
        await release(at);
      },
    };
  }

  return {
    async reserve(client: string, now: number = Date.now()): Promise<BudgetRefund | null> {
      const keys = keysOf(client);
      return isSharedMode() ? reserveShared(keys, now) : reserveLocal(keys, now);
    },
    async attempt(client: string, now: number = Date.now()): Promise<BudgetAttempt | null> {
      const keys = keysOf(client);
      return isSharedMode() ? attemptShared(keys, now) : attemptLocal(keys, now);
    },
  };
}

/** An attempt that is never counted, for a client outside the budget. */
function freeAttempt(): BudgetAttempt {
  return {
    async refund() {},
    async fail() {},
  };
}

const verifyBudget = createFailureBudget({ name: 'verify', clientMax: CLIENT_MAX_FAILURES, widerMax: [CLIENT_MAX_FAILURES * 2, CLIENT_MAX_FAILURES * 4], globalMax: GLOBAL_MAX_FAILURES });

export function reserveVerifyProbe(client: string, now: number = Date.now()): Promise<BudgetAttempt | null> {
  return verifyBudget.attempt(client, now);
}

/**
 * The sign-in routes themselves (/api/auth/session, /api/auth/stalwart-context,
 * /api/auth/totp-token-exchange) forward the credential to the mail server
 * exactly like the pre-check does, so they are the same password oracle and
 * burn the same upstream failure allowance. They have no browser-side
 * fallback, so a client over budget gets a 429 instead of an answer. There is
 * no global ceiling here: one would let a handful of wrong passwords lock
 * every user out of signing in for the window, which is the outcome this
 * guards against. The real client address is forwarded upstream instead (see
 * lib/auth/client-address.ts), so a mail server that trusts this host
 * attributes the failures to the client that caused them.
 */
const loginBudget = createFailureBudget({ name: 'login', clientMax: CLIENT_MAX_FAILURES, widerMax: [20, 40], globalMax: Infinity });

/**
 * Networks on LOGIN_RATE_LIMIT_ALLOWLIST skip the sign-in budget. Everyone
 * behind one NAT address (an office, a branch) shares a client key, so one
 * person retrying an old password would otherwise block every colleague
 * there from signing in for the rest of the window. The list is parsed again
 * only when the variable changes. An entry it cannot use is logged and
 * ignored, so a malformed one exempts nobody.
 */
interface Allowlist {
  v4: BlockList;
  v6: BlockList;
}

let allowlist: { raw: string; networks: Allowlist | null } | undefined;

/** An IPv4 address written as IPv6 (::ffff:192.0.2.1), in any spelling. */
function isV4Mapped(address: string): boolean {
  const groups = parseV6Groups(address);
  return !!groups && groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
}

function addAllowlistEntry(networks: Allowlist, entry: string): boolean {
  const slash = entry.indexOf('/');
  const address = slash < 0 ? entry : entry.slice(0, slash);
  const family = isIP(address);
  // A zone id names an interface of this host, never a remote client. IPv4
  // networks must be written as IPv4: a client is matched only against its
  // own family, so ::ffff:192.0.2.0/120 would silently match nobody.
  if (family === 0 || address.includes('%') || (family === 6 && isV4Mapped(address))) return false;
  const list = family === 6 ? networks.v6 : networks.v4;
  const type = family === 6 ? 'ipv6' : 'ipv4';
  try {
    if (slash < 0) {
      list.addAddress(address, type);
      return true;
    }
    // Plain digits without a leading zero, so neither "/" nor "/00" becomes /0.
    const prefix = entry.slice(slash + 1);
    if (!/^(0|[1-9]\d{0,2})$/.test(prefix) || Number(prefix) > (family === 6 ? 128 : 32)) return false;
    list.addSubnet(address, Number(prefix), type);
    return true;
  } catch {
    return false;
  }
}

function allowlistedNetworks(): Allowlist | null {
  const raw = process.env.LOGIN_RATE_LIMIT_ALLOWLIST ?? '';
  if (allowlist?.raw === raw) return allowlist.networks;
  const networks: Allowlist = { v4: new BlockList(), v6: new BlockList() };
  let entries = 0;
  for (const entry of raw.split(/[\s,]+/).filter(Boolean)) {
    if (addAllowlistEntry(networks, entry)) entries++;
    else logger.warn('LOGIN_RATE_LIMIT_ALLOWLIST: ignoring an invalid entry', { entry });
  }
  allowlist = { raw, networks: entries > 0 ? networks : null };
  return allowlist.networks;
}

/**
 * True when `client` is an address inside a network on
 * LOGIN_RATE_LIMIT_ALLOWLIST. A client is matched only against entries of its
 * own family: ::/0 covers every IPv6 client and no IPv4 one, and an
 * IPv4-mapped client counts as its IPv4 address. A zone id is refused; it
 * never belongs to a remote client, and Node may shorten a long address in
 * front of it.
 */
export function isExemptFromLoginBudget(client: string): boolean {
  const networks = allowlistedNetworks();
  const family = isIP(client);
  if (!networks || family === 0 || client.includes('%')) return false;
  if (family === 4) return networks.v4.check(client, 'ipv4');
  return isV4Mapped(client) ? networks.v4.check(client, 'ipv6') : networks.v6.check(client, 'ipv6');
}

export async function reserveLoginAttempt(client: string, now: number = Date.now()): Promise<BudgetAttempt | null> {
  // Nothing counted, so nothing to settle.
  if (isExemptFromLoginBudget(client)) return freeAttempt();
  return loginBudget.attempt(client, now);
}

/**
 * The admin OAuth setup can sign in to Stalwart with a Stalwart admin's own
 * password or API key (#1611), which makes it a password oracle for anyone
 * with admin access to the webmail. Signed-in admins only, so the ceiling
 * across all clients locks nobody but them out.
 */
const adminSignInBudget = createFailureBudget({ name: 'admin-stalwart-sign-in', clientMax: CLIENT_MAX_FAILURES, widerMax: [CLIENT_MAX_FAILURES * 2, CLIENT_MAX_FAILURES * 4], globalMax: 20 });

export function reserveAdminSignInAttempt(client: string, now: number = Date.now()): Promise<BudgetAttempt | null> {
  return adminSignInBudget.attempt(client, now);
}

/** Seconds a client over budget is told to wait (Retry-After). */
export const LOGIN_BUDGET_RETRY_AFTER_SECONDS = Math.ceil(WINDOW_MS / 1000);
