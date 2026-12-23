import { resolveTxt } from 'node:dns/promises';
import type { X509Certificate } from 'node:crypto';
import { fetchPublicUrl } from '@/lib/security/url-guard';
import { organizationalDomain, registrableDomain } from '@/lib/public-suffixes';
import { logger } from '@/lib/logger';
import { validateMarkCertificate, type MarkType } from './certificate';
import { dmarcAllowsBimi, pickBimiRecord, pickDmarcRecord } from './records';
import { bimiRoots } from './roots';
import { checkedSvg, rasterize, MAX_DRAWINGS, MAX_SELF_ASSERTED_BYTES } from './svg';

/**
 * The receiver side of BIMI, which Stalwart doesn't do: for a From domain,
 * check its DMARC policy, find its assertion record, validate the mark
 * certificate when there is one, and turn the logo into a PNG.
 *
 * The caller decides whether the message itself passed DMARC; this only
 * answers per domain, so one lookup serves every message from it.
 *
 * A lookup reaches the sender's own name server, as a remote picture reaches
 * its web server, so it goes by the same permission: a name below the
 * organisational domain is looked up only when the caller says it may be
 * (BimiReach.exact). Otherwise the organisational domain, which all mail of
 * the sender shares, is asked in its place.
 */

export type BimiStatus = 'verified' | 'self-asserted';

export interface BimiIndicator {
  /** `verified`: a VMC or CMC backs the logo. `self-asserted`: only the DNS record does. */
  status: BimiStatus;
  png: Buffer;
  markType?: MarkType;
  organization?: string;
  issuer?: string;
  /** The domain whose record names the logo: the one looked up, or its organisational domain. */
  domain?: string;
  /** Of an organisational domain's logo: its DMARC policy lets the names below it show it too. */
  coversSubdomains?: boolean;
}

/** How far down a lookup for a name below an organisational domain may go. */
export interface BimiReach {
  /** The name itself may be looked up: the message's remote content may load. */
  exact?: boolean;
  /**
   * Who asks (`owners` in lib/sender-icon-access.ts). Without `exact`, a
   * signed-in caller still gets the kept answer for a name it asked for with
   * `exact` before. That someone else did isn't told: the answer is then the
   * one for a name nobody asked for.
   */
  askers?: readonly string[];
}

const SELECTOR = 'default';
const MAX_PEM_BYTES = 128 * 1024;
const MAX_CRL_BYTES = 2 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 3;
const POSITIVE_TTL_MS = 24 * 60 * 60 * 1000;
const NEGATIVE_TTL_MS = 6 * 60 * 60 * 1000;
/** After a DNS or network failure: try again soon rather than hide the logo for hours. */
const ERROR_TTL_MS = 10 * 60 * 1000;
const CRL_TTL_MS = 6 * 60 * 60 * 1000;
const CACHE_MAX = 2000;
const CRL_CACHE_MAX = 50;
/** Pairs of a signed-in caller and a name it asked for with `exact`; the oldest go first. */
const EXACT_ASKED_MAX = 20_000;
/**
 * Concurrent uncached lookups of signed-in callers; over it a domain is
 * simply missing for now. One caller may run a quarter of them
 * (RUNNING_PER_CALLER in lib/sender-icon-access.ts), so no one caller holds
 * them all.
 */
const MAX_IN_FLIGHT = 64;
/** How long a lookup waits for one of the MAX_DRAWINGS drawing slots. */
const DRAW_SLOT_WAIT_MS = 15_000;
/** How often the log says that the drawing process doesn't start; every lookup with a logo runs into it. */
const DRAWING_NOT_STARTED_WARN_MS = 60_000;

/*
 * Callers without a session (the mobile app's logo request, and whoever
 * else sends a request of that shape) are served from a pool of their own.
 * Signed-in callers take nothing from it and wait for nothing in it, so
 * however it is used, the mail view keeps its lookups, its drawings and
 * its cache.
 */
/**
 * Lookups started by callers without a session that run at once, all such
 * callers together. Protects the MAX_IN_FLIGHT lookups of signed-in users:
 * those are counted apart and never taken by a sessionless caller.
 */
export const SESSIONLESS_MAX_IN_FLIGHT = 4;
/**
 * Drawing slots (of MAX_DRAWINGS) such lookups hold at once; they also wait
 * while any signed-in lookup waits for a slot. Protects the drawing of the
 * logos signed-in users asked for.
 */
export const SESSIONLESS_MAX_DRAWINGS = 1;
/**
 * Answers kept for sessionless callers. Each is for the caller that asked
 * (one client address) and nobody else: from an answer that comes at once,
 * or may be kept while others are "not now", a stranger would see which
 * domains someone here got mail from. Sessionless callers don't read the
 * answers of signed-in lookups for the same reason, and don't write them, so
 * they can't push an entry out or replace one.
 */
export const SESSIONLESS_CACHE_MAX = 1000;
/**
 * A sessionless lookup waits this long for one of the
 * SESSIONLESS_MAX_IN_FLIGHT places. The app asks for the logos of a whole
 * list at once and doesn't ask again for one it was told is missing.
 */
const SESSIONLESS_WAIT_MS = 8_000;
/** Lookups of one sessionless caller, and of all of them, that wait at once. */
const SESSIONLESS_MAX_WAITING_PER_CALLER = 40;
const SESSIONLESS_MAX_WAITING = 160;

const DOMAIN_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/** A host name we may look up: public-looking, lower case, no trailing dot. */
export function normalizeBimiDomain(domain: string | null | undefined): string | null {
  const lower = domain?.trim().toLowerCase().replace(/\.$/, '');
  if (!lower || lower.length > 253 || !DOMAIN_RE.test(lower)) return null;
  // Names a local resolver may answer for the LAN rather than the sender.
  if (/(^|\.)(localhost|local|internal|lan|home|arpa)$/.test(lower)) return null;
  return lower;
}

class TemporaryError extends Error {}
/** The logo couldn't be drawn just now for reasons of this server's own: nothing to remember. */
class BusyError extends Error {}

/**
 * At most `max` holders at once; the others wait in turn, up to `waitMs`.
 * A slot is given back by the release function `acquire` resolves with, or
 * null when the wait ran out. Sessionless lookups hold at most
 * `sessionlessMax` of the slots, and get a free one only when no other
 * lookup waits for it.
 */
function drawingSlots(max: number, sessionlessMax: number, waitMs: number) {
  type Waiter = (release: () => void) => void;
  let running = 0;
  let sessionlessRunning = 0;
  const waiting: Waiter[] = [];
  const sessionlessWaiting: Waiter[] = [];
  const hold = (sessionless: boolean) => {
    running++;
    if (sessionless) sessionlessRunning++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      running--;
      if (sessionless) sessionlessRunning--;
      handOut();
    };
  };
  /** Free slots go to the waiting lookups of signed-in callers first. */
  const handOut = () => {
    while (running < max) {
      const next = waiting.shift();
      if (next) {
        next(hold(false));
        continue;
      }
      if (sessionlessRunning >= sessionlessMax) return;
      const sessionless = sessionlessWaiting.shift();
      if (!sessionless) return;
      sessionless(hold(true));
    }
  };
  return {
    acquire(sessionless = false): Promise<(() => void) | null> {
      const queue = sessionless ? sessionlessWaiting : waiting;
      return new Promise((resolve) => {
        const take: Waiter = (slot) => {
          clearTimeout(timer);
          resolve(slot);
        };
        const timer = setTimeout(() => {
          const at = queue.indexOf(take);
          if (at !== -1) queue.splice(at, 1);
          resolve(null);
        }, waitMs);
        queue.push(take);
        handOut();
      });
    },
  };
}

/**
 * Places for `max` holders at once. The others wait in turn for up to
 * `waitMs`, at most `maxWaitingPerOwner` of one owner and `maxWaiting` in
 * all. Resolves with the function that gives the place back, or null.
 */
function places(max: number, waitMs: number, maxWaitingPerOwner: number, maxWaiting: number) {
  let running = 0;
  const waiting: Array<{ owner: string; take: (release: () => void) => void }> = [];
  const hold = () => {
    running++;
    let done = false;
    return () => {
      if (done) return;
      done = true;
      running--;
      waiting.shift()?.take(hold());
    };
  };
  return {
    async acquire(owner: string): Promise<(() => void) | null> {
      if (running < max) return hold();
      if (waitMs <= 0 || waiting.length >= maxWaiting || waiting.filter((w) => w.owner === owner).length >= maxWaitingPerOwner) return null;
      return new Promise((resolve) => {
        const entry = { owner, take: (release: () => void) => { clearTimeout(timer); resolve(release); } };
        const timer = setTimeout(() => {
          waiting.splice(waiting.indexOf(entry), 1);
          resolve(null);
        }, waitMs);
        waiting.push(entry);
      });
    },
  };
}

export interface BimiResolverDeps {
  resolveTxt: (name: string) => Promise<string[][]>;
  /** GET a URL with a byte ceiling; null on 4xx/5xx, throws on network failure. */
  fetchBytes: (url: string, maxBytes: number, allowHttp: boolean) => Promise<Uint8Array | null>;
  roots: () => readonly X509Certificate[];
  now: () => number;
  /** How long a sessionless lookup waits for a place. */
  sessionlessWaitMs: number;
}

async function readCapped(body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<Uint8Array | null> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

async function defaultFetchBytes(url: string, maxBytes: number, allowHttp: boolean): Promise<Uint8Array | null> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const parsed = new URL(current);
    if (parsed.protocol !== 'https:' && !(allowHttp && parsed.protocol === 'http:')) return null;
    // fetchPublicUrl refuses private addresses at connect time; the URLs
    // come from DNS records any sender controls.
    const get = () => fetchPublicUrl(current, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { 'User-Agent': 'Bulwark-Webmail-BIMI' },
    });
    let response: Awaited<ReturnType<typeof fetchPublicUrl>>;
    try {
      response = await get();
    } catch (err) {
      // Some logo hosts reset the first connection now and then (seen with
      // Valimail's); one more try saves showing no logo for ten minutes.
      if ((err as { cause?: { code?: string } }).cause?.code !== 'ECONNRESET') throw err;
      response = await get();
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (!location) return null;
      current = new URL(location, current).href;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    return readCapped(response.body as ReadableStream<Uint8Array> | null, maxBytes);
  }
  return null;
}

async function defaultResolveTxt(name: string): Promise<string[][]> {
  return resolveTxt(name);
}

const defaultDeps: BimiResolverDeps = {
  resolveTxt: defaultResolveTxt,
  fetchBytes: defaultFetchBytes,
  roots: bimiRoots,
  now: () => Date.now(),
  sessionlessWaitMs: SESSIONLESS_WAIT_MS,
};

interface CacheEntry {
  indicator: BimiIndicator | null;
  expiresAt: number;
}

export interface BimiAnswer {
  indicator: BimiIndicator | null;
  /**
   * The answer is "not now", not "no logo": no lookup could start for an
   * uncached domain (busy, or the caller's budget is spent), or the logo
   * couldn't be drawn because this server was busy. Nothing was remembered.
   */
  deferred: boolean;
}

export function createBimiResolver(overrides: Partial<BimiResolverDeps> = {}) {
  const deps = { ...defaultDeps, ...overrides };
  const cache = new Map<string, CacheEntry>();
  const crlCache = new Map<string, { bytes: Uint8Array | null; expiresAt: number }>();
  const inFlight = new Map<string, Promise<BimiAnswer>>();
  // The same two for the lookups that callers without a session started, by caller and domain.
  const sessionlessCache = new Map<string, CacheEntry>();
  const sessionlessInFlight = new Map<string, Promise<BimiAnswer>>();
  const sessionlessPlaces = places(SESSIONLESS_MAX_IN_FLIGHT, deps.sessionlessWaitMs, SESSIONLESS_MAX_WAITING_PER_CALLER, SESSIONLESS_MAX_WAITING);
  // Who was given the answer for which name below an organisational domain itself (BimiReach.askers).
  const exactAsked = new Set<string>();
  // Signed-in lookups that wait to hear whether their caller may start them.
  let asking = 0;
  // Drawing is the expensive step; only a few run at once, whatever the
  // number of lookups waiting for one.
  const drawing = drawingSlots(MAX_DRAWINGS, SESSIONLESS_MAX_DRAWINGS, DRAW_SLOT_WAIT_MS);
  let drawingNotStartedWarnedAt = -Infinity;

  /** While the drawing process doesn't start, no sender has a logo: said as a warning, once per interval. */
  function drawingNotStarted(domain: string, reason: string) {
    const now = deps.now();
    if (now - drawingNotStartedWarnedAt < DRAWING_NOT_STARTED_WARN_MS) return;
    drawingNotStartedWarnedAt = now;
    logger.warn('BIMI logos are not shown: the process that draws them does not start', { domain, reason });
  }

  function remember(into: Map<string, CacheEntry>, max: number, key: string, indicator: BimiIndicator | null, ttl: number) {
    into.delete(key);
    // Map keeps insertion order: the first key is the oldest.
    while (into.size >= max) into.delete(into.keys().next().value!);
    into.set(key, { indicator, expiresAt: deps.now() + ttl });
  }

  async function txt(name: string): Promise<string[]> {
    try {
      return (await deps.resolveTxt(name)).map((chunks) => chunks.join(''));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOTFOUND' || code === 'ENODATA') return [];
      throw new TemporaryError(`DNS ${code ?? 'error'} for ${name}`);
    }
  }

  async function fetchCrl(url: string): Promise<Uint8Array | null> {
    const cached = crlCache.get(url);
    if (cached && cached.expiresAt > deps.now()) return cached.bytes;
    let bytes: Uint8Array | null = null;
    try {
      bytes = await deps.fetchBytes(url, MAX_CRL_BYTES, true);
    } catch {
      bytes = null;
    }
    while (crlCache.size >= CRL_CACHE_MAX) crlCache.delete(crlCache.keys().next().value!);
    // An unreachable CRL is asked for again after the error delay, not hours later.
    crlCache.set(url, { bytes, expiresAt: deps.now() + (bytes ? CRL_TTL_MS : ERROR_TTL_MS) });
    return bytes;
  }

  async function fetchText(url: string, maxBytes: number): Promise<string | null> {
    try {
      const bytes = await deps.fetchBytes(url, maxBytes, false);
      return bytes ? Buffer.from(bytes).toString('utf8') : null;
    } catch (err) {
      // undici reports "fetch failed" and keeps the reason in `cause`.
      const cause = (err as { cause?: { code?: string; message?: string } }).cause;
      const reason = cause ? ` (${cause.code ?? cause.message})` : '';
      throw new TemporaryError(`fetch failed for ${url}: ${(err as Error).message}${reason}`);
    }
  }

  async function lookup(domain: string, sessionless: boolean): Promise<{ indicator: BimiIndicator | null; ttl: number }> {
    const none = { indicator: null, ttl: NEGATIVE_TTL_MS };
    const organizational = registrableDomain(domain);
    const isSubdomain = organizational !== domain;

    const [authorDmarc, orgDmarc] = await Promise.all([
      txt(`_dmarc.${domain}`).then(pickDmarcRecord),
      isSubdomain ? txt(`_dmarc.${organizational}`).then(pickDmarcRecord) : Promise.resolve(null),
    ]);
    if (!dmarcAllowsBimi(authorDmarc, isSubdomain ? orgDmarc : authorDmarc, isSubdomain)) return none;

    // The author domain's record, else the organizational domain's. A record
    // that declines BIMI stops the search.
    let record = pickBimiRecord(await txt(`${SELECTOR}._bimi.${domain}`));
    let foundAt = domain;
    if (!record && isSubdomain) {
      record = pickBimiRecord(await txt(`${SELECTOR}._bimi.${organizational}`));
      foundAt = organizational;
    }
    if (!record || record.declined) return none;

    let svg: string | null;
    let indicator: Omit<BimiIndicator, 'png' | 'domain' | 'coversSubdomains'>;
    let ttl = POSITIVE_TTL_MS;
    if (record.evidenceUrl) {
      const pem = await fetchText(record.evidenceUrl, MAX_PEM_BYTES);
      if (!pem) return none;
      const check = await validateMarkCertificate(pem, {
        domains: [...new Set([domain, organizational])],
        selector: SELECTOR,
        roots: deps.roots(),
        now: deps.now(),
        fetchCrl,
      });
      // An evidence document that doesn't validate fails BIMI outright; the
      // self-published logo next to it doesn't count instead.
      if (!check.ok) {
        logger.debug('BIMI certificate rejected', { domain, reason: check.reason });
        return none;
      }
      svg = check.mark.svg;
      indicator = {
        status: 'verified',
        markType: check.mark.markType,
        organization: check.mark.organization,
        issuer: check.mark.issuer,
      };
      ttl = Math.max(0, Math.min(ttl, check.mark.notAfter - deps.now()));
    } else {
      if (!record.logoUrl) return none;
      svg = await fetchText(record.logoUrl, MAX_SELF_ASSERTED_BYTES);
      if (!svg) return none;
      indicator = { status: 'self-asserted' };
    }

    const checked = checkedSvg(svg, { strictProfile: indicator.status === 'self-asserted' });
    if (!checked.ok) {
      logger.debug('BIMI logo rejected', { domain, reason: checked.reason });
      return none;
    }
    // The certified logo goes through the same check above and the same
    // bounded drawing here. What is drawn is the checked document.
    const release = await drawing.acquire(sessionless);
    if (!release) throw new BusyError(`no free drawing slot for ${domain}`);
    let png: Buffer;
    try {
      png = await rasterize(checked.svg, { onStopped: release });
    } catch (err) {
      // A logo that fails to draw or draws past its own deadline is cached as
      // no logo like any other refused one. A drawing that didn't run its
      // course because of this server (it couldn't start, or the server was
      // too busy to hear back in time) says nothing about the logo.
      if ((err as { temporary?: unknown }).temporary === true) {
        if ((err as { neverStarted?: unknown }).neverStarted === true) drawingNotStarted(domain, (err as Error).message);
        throw new BusyError(`BIMI logo not drawn for ${domain}: ${(err as Error).message}`);
      }
      logger.debug('BIMI logo not drawn', { domain, reason: (err as Error).message });
      return none;
    }
    const coversSubdomains = !isSubdomain && dmarcAllowsBimi(null, authorDmarc, true);
    return { indicator: { ...indicator, png, domain: foundAt, coversSubdomains }, ttl };
  }

  /**
   * The indicator for a From domain, and whether the answer had to be put
   * off. Cached per domain; concurrent calls for one domain share a lookup.
   * A new lookup starts only when fewer than MAX_IN_FLIGHT run and
   * `mayStart` (asked only then) agrees; otherwise the answer is what the
   * cache had, `deferred`, and worth asking for again later.
   *
   * `sessionless` names a caller without a session. It is answered from a
   * pool of its kind: SESSIONLESS_MAX_IN_FLIGHT lookups at once, for which it
   * waits a little, and one drawing slot. It reads and joins only what it
   * asked for itself. A signed-in caller waits for nothing in that pool.
   * `finished` runs before a lookup gives its place to the next.
   *
   * A name below an organisational domain is looked up itself, and its
   * answer shared, only as far as `reach` allows. Otherwise the answer is the
   * organisational domain's where its policy covers the names below it, as
   * the lookup of a name that publishes nothing itself ends.
   */
  async function answer(
    rawDomain: string,
    mayStart?: () => Promise<boolean>,
    sessionless: string | false = false,
    finished?: () => Promise<void>,
    reach: BimiReach = {},
  ): Promise<BimiAnswer> {
    const domain = normalizeBimiDomain(rawDomain);
    if (!domain) return { indicator: null, deferred: false };
    const organizational = organizationalDomain(domain);
    if (organizational !== domain) {
      if (reach.exact) {
        const found = await answerFor(domain, mayStart, sessionless, finished);
        if (sessionless === false && !found.deferred) askedExactly(domain, reach.askers);
        return found;
      }
      if (!knowsExactly(domain, sessionless, reach.askers)) {
        if (!organizational) return { indicator: null, deferred: false };
        const found = await answerFor(organizational, mayStart, sessionless, finished);
        return found.indicator?.coversSubdomains ? found : { ...found, indicator: null };
      }
    }
    return answerFor(domain, mayStart, sessionless, finished);
  }

  function askedExactly(domain: string, askers: readonly string[] = []) {
    for (const asker of askers) {
      const pair = `${asker}\n${domain}`;
      exactAsked.delete(pair);
      while (exactAsked.size >= EXACT_ASKED_MAX) exactAsked.delete(exactAsked.values().next().value!);
      exactAsked.add(pair);
    }
  }

  /** Whether this caller was given the answer for the name itself, and it is still kept. */
  function knowsExactly(domain: string, sessionless: string | false, askers: readonly string[] = []): boolean {
    const kept = (entry: CacheEntry | undefined) => !!entry && entry.expiresAt > deps.now();
    // What is kept for a caller without a session is only what it asked for itself.
    if (sessionless !== false) {
      return kept(sessionlessCache.get(`${sessionless}\n${domain}`));
    }
    return kept(cache.get(domain)) && askers.some((asker) => exactAsked.has(`${asker}\n${domain}`));
  }

  /** `answer` for the very name given. */
  async function answerFor(
    domain: string,
    mayStart: (() => Promise<boolean>) | undefined,
    sessionless: string | false,
    finished: (() => Promise<void>) | undefined,
  ): Promise<BimiAnswer> {
    const own = sessionless !== false;
    const kept = own ? sessionlessCache : cache;
    const pool = own ? sessionlessInFlight : inFlight;
    const key = own ? `${sessionless}\n${domain}` : domain;
    const known = (): Promise<BimiAnswer> | BimiAnswer | undefined => {
      const entry = kept.get(key);
      if (entry && entry.expiresAt > deps.now()) return { indicator: entry.indicator, deferred: false };
      return pool.get(key);
    };

    const now = known();
    if (now) return now;
    const stale = kept.get(key)?.indicator ?? null;
    const deferred = { indicator: stale, deferred: true };

    const run = async (): Promise<BimiAnswer> => {
      try {
        const { indicator, ttl } = await lookup(domain, own);
        remember(kept, own ? SESSIONLESS_CACHE_MAX : CACHE_MAX, key, indicator, ttl);
        return { indicator, deferred: false };
      } catch (err) {
        // The server was busy: nothing is remembered, and the answer is "not now".
        if (err instanceof BusyError) {
          logger.debug('BIMI logo put off', { domain, error: err.message });
          return deferred;
        }
        if (err instanceof TemporaryError) logger.debug('BIMI lookup failed, retrying later', { domain, error: err.message });
        else logger.warn('BIMI lookup failed', { domain, error: (err as Error).message });
        // Keep showing what we had; otherwise ask again after a short pause.
        remember(kept, own ? SESSIONLESS_CACHE_MAX : CACHE_MAX, key, stale, ERROR_TTL_MS);
        return { indicator: stale, deferred: false };
      } finally {
        pool.delete(key);
      }
    };
    const start = () => {
      const running = run();
      pool.set(key, running);
      return running;
    };

    if (own) {
      const leave = await sessionlessPlaces.acquire(sessionless);
      if (!leave) return deferred;
      try {
        // The same caller may have looked it up or started it meanwhile.
        const meanwhile = known();
        if (meanwhile) return await meanwhile;
        if (mayStart && !(await mayStart())) return deferred;
        return await (known() ?? start());
      } finally {
        await finished?.();
        leave();
      }
    }

    // A lookup that is asking `mayStart` keeps its place among the running
    // ones meanwhile, so a caller is only asked (and its budget only
    // charged) for a lookup that has room to run.
    if (inFlight.size + asking >= MAX_IN_FLIGHT) return deferred;
    if (mayStart) {
      asking++;
      let allowed: boolean;
      try {
        allowed = await mayStart();
      } finally {
        asking--;
      }
      if (!allowed) return deferred;
      // Another caller may have looked it up or started it meanwhile.
      const meanwhile = known();
      if (meanwhile) return meanwhile;
      if (inFlight.size >= MAX_IN_FLIGHT) return deferred;
    }
    return start();
  }

  /** The indicator for a From domain, or null; `reach` as in `answer`. */
  async function resolve(rawDomain: string, reach?: BimiReach): Promise<BimiIndicator | null> {
    return (await answer(rawDomain, undefined, false, undefined, reach)).indicator;
  }

  return { answer, resolve, clear: () => { cache.clear(); sessionlessCache.clear(); exactAsked.clear(); crlCache.clear(); } };
}

let shared: ReturnType<typeof createBimiResolver> | null = null;

export function bimiResolver() {
  if (!shared) shared = createBimiResolver();
  return shared;
}
