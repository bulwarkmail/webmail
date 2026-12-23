import { NextRequest, NextResponse } from 'next/server';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { getLiveStalwartCredentials } from '@/lib/stalwart/credentials';
import { isNoThirdPartyTrafficOn, thirdPartyRefusal } from '@/lib/admin/third-party-mode';
import { DisallowedUrlError, fetchPublicUrl, type PublicFetchResponse } from '@/lib/security/url-guard';
import { readBodyCapped } from '@/lib/security/capped-body';
import { createHeldBodyBudget, HELD_BODIES_RETRY_AFTER_S, HeldBodiesFullError, mailboxOwner, type HeldBody } from '@/lib/security/held-bodies';
import { noStore } from '@/lib/api/no-store';
import { PASSED_THROUGH_HEADERS } from '@/lib/api/passed-through';

const MAX_BYTES = 2 * 1024 * 1024;
/** Answers held at once. A key is a few kilobytes, so a message to a hundred people stays far below. */
const keyBudget = createHeldBodyBudget(() => ({ bytesPerOwner: 16 * 1024 * 1024, bytesInAll: 64 * 1024 * 1024 }));
// Under the client's own 5 s abort, so the server answers first.
const TIMEOUT_MS = 4000;
const MAX_REDIRECTS = 3;

const DOMAIN_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/;
// z-base-32 of a SHA-1 digest: 20 bytes -> 32 characters.
const HASH_RE = /^[ybndrfg8ejkmcpqxot1uwisza345h769]{32}$/;

/**
 * The three WKD layouts the client tries, in the same order. The URL is built
 * here from validated parts: the caller never supplies one, so this is not a
 * fetch-anything proxy, only `/.well-known/openpgpkey/...` on a host name.
 */
function wkdUrl(variant: number, domain: string, hash: string, localPart: string): string | null {
  const l = encodeURIComponent(localPart);
  switch (variant) {
    case 0: return `https://openpgpkey.${domain}/.well-known/openpgpkey/${domain}/hu/${hash}?l=${l}`;
    case 1: return `https://${domain}/.well-known/openpgpkey/hu/${hash}?l=${l}`;
    case 2: return `https://openpgpkey.${domain}/.well-known/openpgpkey/hu/${hash}?l=${l}`;
    default: return null;
  }
}

const notFound = () => NextResponse.json({ error: 'No key found' }, { status: 404 });

/**
 * POST /api/wkd-lookup  { domain, hash, localPart, variant }
 *
 * Server-side OpenPGP WKD fetch: key servers don't send CORS headers, so the
 * browser can't read them. Answers with the raw bytes of that one URL (the
 * client checks that they are a key and tries the next variant otherwise).
 * Only logged-in users may use it; off in the no-third-party mode.
 */
export const POST = noStore(async function POST(request: NextRequest) {
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  const creds = await getLiveStalwartCredentials(request);
  if (!creds) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 });
  if (await isNoThirdPartyTrafficOn()) return thirdPartyRefusal('Key lookups at other domains');

  let body: { domain?: unknown; hash?: unknown; localPart?: unknown; variant?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }
  const { domain, hash, localPart, variant } = body ?? {};
  if (
    typeof domain !== 'string' || domain.length > 253 || !DOMAIN_RE.test(domain)
    || typeof hash !== 'string' || !HASH_RE.test(hash)
    || typeof localPart !== 'string' || localPart.length === 0 || localPart.length > 256
    || typeof variant !== 'number'
  ) {
    return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  }
  const start = wkdUrl(variant, domain, hash, localPart);
  if (!start) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const held: HeldBody | null = keyBudget.take(mailboxOwner(creds));
  let sending = false;
  try {
    // Every hop, redirect targets included, goes through fetchPublicUrl, which
    // refuses internal addresses (same guard as /api/fetch-ical). No private
    // host exception is passed: WKD hosts are public by definition.
    let current = start;
    let response: PublicFetchResponse | undefined;
    for (let i = 0; i <= MAX_REDIRECTS; i++) {
      try {
        response = await fetchPublicUrl(current, {
          signal: controller.signal,
          headers: { 'Accept': 'application/pgp-keys', 'User-Agent': 'Bulwark-Webmail-WKD' },
        });
      } catch (error) {
        if (error instanceof DisallowedUrlError) return notFound();
        throw error;
      }
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) return notFound();
        const next = new URL(location, current);
        if (next.protocol !== 'https:') return notFound();
        current = next.toString();
        continue;
      }
      break;
    }

    if (!response || !response.ok) return notFound();
    const contentLength = response.headers.get('content-length');
    if (contentLength && parseInt(contentLength, 10) > MAX_BYTES) return notFound();
    const buffer = await readBodyCapped(response, MAX_BYTES, controller, held ?? undefined);
    if (!buffer) return notFound();

    sending = true;
    return new NextResponse(held?.respond(buffer) ?? buffer, {
      status: 200,
      headers: {
        ...PASSED_THROUGH_HEADERS,
        'Content-Type': 'application/octet-stream',
        'Content-Length': buffer.byteLength.toString(),
        'Cache-Control': 'no-store',
      },
    });
  } catch (error: unknown) {
    if (error instanceof HeldBodiesFullError) {
      return NextResponse.json({ error: 'Too many key lookups at once' }, {
        status: 503, headers: { 'Retry-After': String(HELD_BODIES_RETRY_AFTER_S) },
      });
    }
    if (error instanceof Error && error.name === 'AbortError') {
      return NextResponse.json({ error: 'Request timed out' }, { status: 504 });
    }
    return NextResponse.json({ error: 'Failed to fetch key' }, { status: 502 });
  } finally {
    clearTimeout(timeout);
    if (!sending) held?.release();
  }
});
