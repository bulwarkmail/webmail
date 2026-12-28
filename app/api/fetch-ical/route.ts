import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { getLiveStalwartCredentials, type LiveStalwartCredentials } from '@/lib/stalwart/credentials';
import { DisallowedUrlError, fetchPublicUrl, isAllowedPrivateUrl, type PublicFetchResponse } from '@/lib/security/url-guard';
import { readBodyCapped } from '@/lib/security/capped-body';
import { createHeldBodyBudget, HELD_BODIES_RETRY_AFTER_S, HeldBodiesFullError, mailboxOwner, type HeldBody } from '@/lib/security/held-bodies';
import { getStore } from '@/lib/shared-store';
import { configManager } from '@/lib/admin/config-manager';
import { feedForSubject, intranetFeedHost } from '@/lib/admin/company-feeds';
import { companyFeedCache, type FeedResult } from '@/lib/admin/company-feed-cache';
import { mayUseOrganisation } from '@/lib/auth/instance-details';
import type { CompanyFeed } from '@/lib/admin/organisation-policy';
import { serverPolicySubject } from '@/lib/admin/server-policy-subject';
import { mailServerUnavailable, notAuthenticated } from '@/lib/api/responses';
import { readJsonBody } from '@/lib/api/json-body';
import { noStore } from '@/lib/api/no-store';
import { PASSED_THROUGH_HEADERS } from '@/lib/api/passed-through';

const DEFAULT_MAX_BYTES = 25 * 1024 * 1024; // 25MB
// Base budget for a default-sized feed; scaled up with the configured cap so a
// larger allowed body is not cut off by the timer that fit the smaller one.
const BASE_TIMEOUT_MS = 15000;
/**
 * Subscriptions one mailbox may have fetched at once, and per minute. The app
 * refreshes one after the other and an account syncs at most 200, so several
 * browsers starting together stay below both. A refused one keeps the events
 * it has and is asked for again at the app's next check, five minutes later.
 */
const FEEDS_AT_ONCE = 4;
const FEEDS_PER_MINUTE = 300;
/** Feeds held in memory for all mailboxes; one gets at most half. */
const FEED_BYTES_IN_ALL = 96 * 1024 * 1024;
const feedBudget = createHeldBodyBudget(() => {
  // A deployment that raised ICAL_MAX_BYTES still fits two of its feeds per mailbox.
  const bytesInAll = Math.max(FEED_BYTES_IN_ALL, 4 * getMaxResponseSize());
  return { runningPerOwner: FEEDS_AT_ONCE, bytesPerOwner: bytesInAll / 2, bytesInAll };
});

/** Response cap from ICAL_MAX_BYTES (bytes), read per request so a deploy can raise it. (#692) */
function getMaxResponseSize(): number {
  const raw = process.env.ICAL_MAX_BYTES;
  const parsed = raw ? parseInt(raw, 10) : NaN;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_BYTES;
}

function getFetchTimeoutMs(maxBytes: number): number {
  return Math.max(BASE_TIMEOUT_MS, Math.ceil(BASE_TIMEOUT_MS * (maxBytes / DEFAULT_MAX_BYTES)));
}

function tooLarge(maxBytes: number) {
  const limitMb = Math.round((maxBytes / (1024 * 1024)) * 10) / 10;
  return NextResponse.json(
    { error: `Calendar feed is larger than the ${limitMb} MB limit (ICAL_MAX_BYTES)` },
    { status: 413 },
  );
}

/** 429 when this mailbox asks too often, 503 when the server holds too much. */
function busy(status: 429 | 503, retryAfterS = HELD_BODIES_RETRY_AFTER_S) {
  return NextResponse.json(
    { error: 'Too many calendars are being fetched right now, try again in a moment' },
    { status, headers: { 'Retry-After': String(retryAfterS) } },
  );
}

/** Seconds to wait when `owner` has used up its fetches for this minute, else null. */
async function feedMinuteSpent(owner: string): Promise<number | null> {
  const key = `ical-fetches:${createHash('sha256').update(owner).digest('base64url').slice(0, 22)}`;
  try {
    const result = await getStore().counters.reserve([{ key, max: FEEDS_PER_MINUTE, windowMs: 60_000 }]);
    return result.ok ? null : Math.max(1, Math.ceil(result.retryAfterMs / 1000));
  } catch {
    // Without the shared store the limits of this process still hold.
    return null;
  }
}

/** Percent-decoded, or the text as it is when a `%` in it is no escape (a password "50%off"). */
function decodeOrAsTyped(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function extractBasicAuth(rawUrl: string): { cleanUrl: string; authHeader: string | null } | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  let authHeader: string | null = null;
  if (parsed.username || parsed.password) {
    const username = decodeOrAsTyped(parsed.username);
    const password = decodeOrAsTyped(parsed.password);
    authHeader = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
    parsed.username = '';
    parsed.password = '';
  }

  return { cleanUrl: parsed.toString(), authHeader };
}

type FetchOutcome =
  | { kind: 'ok'; buffer: ArrayBuffer; etag: string | null; lastModified: string | null }
  | { kind: 'not-modified' }
  | { kind: 'error'; response: NextResponse };

/**
 * Fetch one feed. Every hop, redirect targets included, goes through
 * `fetchPublicUrl`, which validates the resolved address inside the socket
 * lookup so a rebinding DNS server cannot steer the connection at an
 * internal host (GHSA-24w9-8r42-8jwm). `allowPrivateHost` lifts that for the
 * one hostname of a company calendar the admin entered (an intranet host);
 * `allowedPrivateUrls` lifts it for exact origins the admin configured through
 * ICAL_ALLOWED_LOCAL_ORIGINS, which any signed-in user may use.
 */
async function fetchIcal(
  url: string,
  options: {
    allowPrivateHost?: string;
    allowedPrivateUrls?: readonly string[];
    etag?: string | null;
    lastModified?: string | null;
    requireCalendar?: boolean;
    held?: HeldBody;
  } = {},
): Promise<FetchOutcome> {
  const fail = (error: string, status: number): FetchOutcome => ({ kind: 'error', response: NextResponse.json({ error }, { status }) });
  const extracted = extractBasicAuth(url);
  if (!extracted) return fail('Invalid or disallowed URL', 400);

  const { cleanUrl, authHeader } = extracted;

  const maxResponseSize = getMaxResponseSize();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), getFetchTimeoutMs(maxResponseSize));

  try {
    const MAX_REDIRECTS = 5;
    let currentUrl = cleanUrl;
    const originalOrigin = new URL(cleanUrl).origin;
    let response: PublicFetchResponse | undefined;

    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      const headers: Record<string, string> = {
        'Accept': 'text/calendar, application/ics, text/plain, */*',
        'User-Agent': 'Bulwark-Webmail-Calendar (+https://bulwarkmail.org)',
      };
      if (authHeader && new URL(currentUrl).origin === originalOrigin) {
        headers['Authorization'] = authHeader;
      }
      if (options.etag) headers['If-None-Match'] = options.etag;
      if (options.lastModified) headers['If-Modified-Since'] = options.lastModified;

      try {
        const init = { signal: controller.signal, headers };
        // The intranet exception holds for the admin's own address only, not
        // for a redirect to another port or host. Private URL exceptions are
        // exact origins: they cover a redirect only to another listed origin.
        const fetchOptions: NonNullable<Parameters<typeof fetchPublicUrl>[2]> = {};
        if (options.allowPrivateHost && new URL(currentUrl).origin === originalOrigin) {
          fetchOptions.allowPrivateHost = options.allowPrivateHost;
        }
        if (options.allowedPrivateUrls?.length) {
          fetchOptions.allowedPrivateUrls = options.allowedPrivateUrls;
        }
        response = Object.keys(fetchOptions).length
          ? await fetchPublicUrl(currentUrl, init, fetchOptions)
          : await fetchPublicUrl(currentUrl, init);
      } catch (error) {
        if (error instanceof DisallowedUrlError) {
          return fail(i === 0 ? 'Invalid or disallowed URL' : 'Redirect to disallowed URL', 400);
        }
        throw error;
      }

      if (response.status === 304 && (options.etag || options.lastModified)) {
        return { kind: 'not-modified' };
      }
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          return fail('Redirect without Location header', 502);
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
      break;
    }

    if (!response || !response.ok) {
      return fail(`Remote server returned ${response?.status ?? 'unknown'}`, 502);
    }

    const contentLength = response.headers.get('content-length');
    if (contentLength && parseInt(contentLength) > maxResponseSize) {
      return { kind: 'error', response: tooLarge(maxResponseSize) };
    }

    // Read up to the cap and no further: a chunked body with no
    // Content-Length used to be buffered whole before it was measured, so a
    // feed that streams for the whole timeout could take the process's
    // memory with it.
    const buffer = await readBodyCapped(response, maxResponseSize, controller, options.held);
    if (!buffer) {
      return { kind: 'error', response: tooLarge(maxResponseSize) };
    }
    // Every signed-in user may fetch from a listed origin, so it hands back
    // calendars only, not whatever else that server has on other paths.
    const listedOrigin = isAllowedPrivateUrl(currentUrl, options.allowedPrivateUrls);
    if ((options.requireCalendar || listedOrigin) && !looksLikeCalendar(buffer)) {
      return fail('The address did not answer with a calendar', 502);
    }
    return { kind: 'ok', buffer, etag: response.headers.get('etag'), lastModified: response.headers.get('last-modified') };
  } catch (error: unknown) {
    if (error instanceof HeldBodiesFullError) return { kind: 'error', response: busy(503) };
    if (error instanceof Error && error.name === 'AbortError') {
      return fail('Request timed out', 504);
    }
    return fail('Failed to fetch calendar', 502);
  } finally {
    clearTimeout(timeout);
  }
}

/** Starts with BEGIN:VCALENDAR (after a byte order mark and blank space). */
function looksLikeCalendar(buffer: ArrayBuffer): boolean {
  // TextDecoder drops a byte order mark; trimStart the rest.
  const head = new TextDecoder().decode(buffer.slice(0, 512)).trimStart();
  return /^BEGIN:VCALENDAR/i.test(head);
}

function icalResponse(buffer: ArrayBuffer, held?: HeldBody): NextResponse {
  return new NextResponse(held ? held.respond(buffer) : buffer, {
    status: 200,
    headers: {
      ...PASSED_THROUGH_HEADERS,
      'Content-Type': 'text/calendar',
      'Content-Length': buffer.byteLength.toString(),
    },
  });
}

/**
 * A company calendar by id (organisation.calendars.feeds). The address comes
 * from the caller's own scoped policy, with their groups read from their
 * JMAP session here, so the browser never sees it and can't ask for the
 * feed of a scope it isn't in. A feed is kept per address for its refresh
 * interval, so many users cost one fetch, and asked again with
 * If-None-Match / If-Modified-Since. A feed that can't be fetched keeps
 * answering with what it last had. Only for a login the mail server takes now,
 * and none at typed servers alone (mayUseOrganisation).
 */
async function fetchCompanyFeed(request: NextRequest, creds: LiveStalwartCredentials, feedId: string): Promise<NextResponse> {
  if (!creds.confirmed) return mailServerUnavailable();
  await configManager.ensureLoaded();
  if (!(await mayUseOrganisation(request, creds))) {
    return NextResponse.json({ error: 'Unknown calendar' }, { status: 404 });
  }
  const subject = await serverPolicySubject(creds);
  const feed = feedForSubject(configManager.getPolicy(), subject, feedId);
  if (!feed) {
    return NextResponse.json({ error: 'Unknown calendar' }, { status: 404 });
  }
  const cached = companyFeedCache.get(feed.url);
  if (cached && Date.now() - cached.fetchedAt < feed.refreshMinutes * 60_000) {
    return icalResponse(cached.body);
  }
  // A feed that just failed isn't asked again for a minute; requests that
  // arrive while it is being fetched wait for that one fetch.
  const failed = companyFeedCache.failure(feed.url);
  const result = failed ?? await companyFeedCache.once(feed.url, () => refreshFeed(feed));
  if ('body' in result) return icalResponse(result.body);
  return NextResponse.json({ error: result.error }, { status: result.status });
}

/** Fetch a company feed into the cache: its body, or why there is none. */
async function refreshFeed(feed: CompanyFeed): Promise<FeedResult> {
  const cached = companyFeedCache.get(feed.url);
  const outcome = await fetchIcal(feed.url, {
    allowPrivateHost: intranetFeedHost(feed) ?? undefined,
    requireCalendar: true,
    etag: cached?.etag,
    lastModified: cached?.lastModified,
  });
  if (outcome.kind === 'ok') {
    companyFeedCache.set(feed.url, { body: outcome.buffer, etag: outcome.etag, lastModified: outcome.lastModified, fetchedAt: Date.now() });
    return { body: outcome.buffer };
  }
  if (cached) {
    // A feed that can't be fetched keeps answering with what it last had.
    if (outcome.kind === 'not-modified') companyFeedCache.set(feed.url, { ...cached, fetchedAt: Date.now() });
    return { body: cached.body };
  }
  const failure = outcome.kind === 'error'
    ? { status: outcome.response.status, error: String(((await outcome.response.json().catch(() => ({}))) as { error?: unknown }).error ?? 'Failed to fetch calendar') }
    : { status: 502, error: 'Failed to fetch calendar' };
  companyFeedCache.fail(feed.url, failure);
  return failure;
}

/**
 * POST /api/fetch-ical
 *
 * Server-side proxy for iCalendar subscription URLs (the browser cannot fetch
 * them directly because of CORS), `{ url }`, and for company calendars by
 * id, `{ feedId }`. Only logged-in users may use it.
 */
export const POST = noStore(async function POST(request: NextRequest) {
  // CSRF gate (GHSA-9mvj-98f5-9q6g): this handler acts with the caller's
  // session cookie, which SameSite=Lax still sends from a same-site page.
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  const creds = await getLiveStalwartCredentials(request);
  if (!creds) return notAuthenticated();

  const body: { url?: string; feedId?: unknown } = await readJsonBody(request);
  if (body === undefined) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });

  if (body && body.feedId !== undefined) {
    if (typeof body.feedId !== 'string' || !body.feedId) {
      return NextResponse.json({ error: 'Unknown calendar' }, { status: 404 });
    }
    return fetchCompanyFeed(request, creds, body.feedId);
  }

  const { url } = body ?? {};

  if (!url || typeof url !== 'string') {
    return NextResponse.json({ error: 'URL is required' }, { status: 400 });
  }

  // The admin configures these exact origins for the deployment; every
  // signed-in mailbox user of the instance may use them. Without the setting,
  // only public URLs are fetched.
  const allowedPrivateUrls = (await mayUseOrganisation(request, creds))
    ? (process.env.ICAL_ALLOWED_LOCAL_ORIGINS ?? '').split(',').map((entry) => entry.trim()).filter(Boolean)
    : [];

  const owner = mailboxOwner(creds);
  const held = feedBudget.take(owner);
  if (!held) return busy(429);
  let sending = false;
  try {
    const wait = await feedMinuteSpent(owner);
    if (wait !== null) return busy(429, wait);
    const outcome = await fetchIcal(url, { allowedPrivateUrls, held });
    if (outcome.kind === 'ok') {
      sending = true;
      return icalResponse(outcome.buffer, held);
    }
    if (outcome.kind === 'error') return outcome.response;
    return NextResponse.json({ error: 'Failed to fetch calendar' }, { status: 502 });
  } finally {
    if (!sending) held.release();
  }
});
