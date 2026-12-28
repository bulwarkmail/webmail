import { NextRequest, NextResponse } from 'next/server';
import { rejectNavigation } from '@/lib/security/form-posts';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { logger } from '@/lib/logger';
import { getStalwartCredentials } from '@/lib/stalwart/credentials';
import { forwardedClientHeaders, loginClientAddress } from '@/lib/auth/client-address';
import { fetchJmapServer } from '@/lib/stalwart/server-fetch';
import { DisallowedUrlError } from '@/lib/security/url-guard';
import { UpstreamBodyTooLargeError, readBodyCapped } from '@/lib/security/capped-body';
import { createHeldBodyBudget, HELD_BODIES_RETRY_AFTER_S, HeldBodiesFullError, mailboxOwner, type HeldBody } from '@/lib/security/held-bodies';
import { bootGateResponse } from '@/lib/shared-store/boot-gate';
import { internalServerError, notAuthenticated } from '@/lib/api/responses';
import { inertContentType, PASSED_THROUGH_HEADERS } from '@/lib/api/passed-through';

/** A PROPFIND listing of a folder with many thousand entries still fits. */
const MAX_PROPFIND_RESPONSE_BYTES = 50 * 1024 * 1024;
/** PROPFIND and MKCALENDAR bodies are a few lines of XML; proxy.ts doesn't run here to cap them. */
const MAX_XML_REQUEST_BYTES = 1024 * 1024;
/** Listings held on their way to the browser: one of the largest per mailbox, two in all. */
const listingBudget = createHeldBodyBudget(() => ({ bytesPerOwner: 64 * 1024 * 1024, bytesInAll: 128 * 1024 * 1024 }));

const ALLOWED_METHODS = new Set(['PROPFIND', 'MKCOL', 'MKCALENDAR', 'GET', 'PUT', 'DELETE', 'MOVE', 'COPY']);

// Stalwart DAV roots the proxy may address: `file` is the user's file storage,
// `cal` their calendar collections (needed for MKCALENDAR, which is the only
// way to pin a calendar's supported-calendar-component-set - #760).
const ALLOWED_COLLECTIONS = new Set(['file', 'cal']);

function normalizeDavRelativePath(rawPath: string): string {
  const sanitized = rawPath.replace(/\\/g, '/').split(/[?#]/, 1)[0] ?? '';
  const segments = sanitized.split('/').filter(Boolean);

  return segments.map((segment) => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      throw new Error('Invalid WebDAV path encoding');
    }

    if (decoded === '.' || decoded === '..' || decoded.includes('/') || decoded.includes('\\') || decoded.includes('\0')) {
      throw new Error('Invalid WebDAV path segment');
    }

    return encodeURIComponent(decoded);
  }).join('/');
}

function buildDavTargetUrl(baseUrl: string, username: string, rawPath: string, collection: string = 'file'): string {
  const rootUrl = new URL(`${baseUrl.replace(/\/$/, '')}/dav/${collection}/${encodeURIComponent(username)}/`);
  const relativePath = normalizeDavRelativePath(rawPath);
  return relativePath ? new URL(relativePath, rootUrl).toString() : rootUrl.toString();
}

/**
 * POST /api/webdav
 * Proxies WebDAV requests to the Stalwart server.
 *
 * Headers:
 *   X-WebDAV-Method: The actual WebDAV method (PROPFIND, MKCOL, MKCALENDAR, GET, PUT, DELETE, MOVE, COPY)
 *   X-WebDAV-Collection: Which DAV root to address - `file` (default) or `cal`
 *   X-WebDAV-Path: Resource path relative to the user's DAV root (default: /)
 *   X-WebDAV-Destination: Destination path for MOVE/COPY (relative to user's DAV root)
 *   Depth: WebDAV Depth header (forwarded as-is)
 *   Content-Type: Forwarded for PROPFIND (XML) and PUT (file upload)
 *   Overwrite: WebDAV Overwrite header for MOVE/COPY
 */
export async function POST(request: NextRequest) {
  // The proxy doesn't run for this route, so it applies the boot gate itself.
  const notReady = bootGateResponse();
  if (notReady) return notReady;
  // CSRF gate (GHSA-9mvj-98f5-9q6g): this handler acts with the caller's
  // session cookie, which SameSite=Lax still sends from a same-site page.
  const crossOrigin = rejectCrossOriginRequest(request) ?? rejectNavigation(request);
  if (crossOrigin) return crossOrigin;
  let held: HeldBody | null = null;
  try {
    const creds = await getStalwartCredentials(request);
    if (!creds) return notAuthenticated();

    const method = request.headers.get('X-WebDAV-Method')?.toUpperCase();
    if (!method || !ALLOWED_METHODS.has(method)) {
      return NextResponse.json({ error: 'Invalid WebDAV method' }, { status: 400 });
    }

    const collection = (request.headers.get('X-WebDAV-Collection') || 'file').toLowerCase();
    if (!ALLOWED_COLLECTIONS.has(collection)) {
      return NextResponse.json({ error: 'Invalid WebDAV collection' }, { status: 400 });
    }

    const davPath = request.headers.get('X-WebDAV-Path') || '/';
    const baseUrl = creds.serverUrl.replace(/\/$/, '');
    const targetUrl = buildDavTargetUrl(baseUrl, creds.username, davPath, collection);

    // Build headers for the upstream request
    const upstreamHeaders: Record<string, string> = {
      'Authorization': creds.authHeader,
      ...forwardedClientHeaders(loginClientAddress(request)),
    };

    // Forward relevant WebDAV headers
    const depth = request.headers.get('Depth');
    if (depth) upstreamHeaders['Depth'] = depth;

    const contentType = request.headers.get('Content-Type');
    if (contentType) upstreamHeaders['Content-Type'] = contentType;

    // For MOVE/COPY, construct the full Destination URL from the relative path
    const destination = request.headers.get('X-WebDAV-Destination');
    if (destination) {
      upstreamHeaders['Destination'] = buildDavTargetUrl(baseUrl, creds.username, destination, collection);
    }

    const overwrite = request.headers.get('Overwrite');
    if (overwrite) upstreamHeaders['Overwrite'] = overwrite;

    // Forward request body for methods that need it.
    // PUT streams directly to upstream to avoid buffering large uploads in memory.
    // PROPFIND and MKCALENDAR bodies are small XML and are read fully.
    let body: ArrayBuffer | ReadableStream<Uint8Array> | null = null;
    if (method === 'PROPFIND' || method === 'MKCALENDAR') {
      body = await readBodyCapped(request, MAX_XML_REQUEST_BYTES);
      if (!body) return NextResponse.json({ error: 'Request body too large' }, { status: 413 });
    } else if (method === 'PUT') {
      body = request.body;
    }

    // A user-chosen server (allowCustomJmapEndpoint) goes through the
    // rebinding-safe fetch; see lib/stalwart/server-fetch.ts.
    const response = await fetchJmapServer(targetUrl, {
      method,
      headers: upstreamHeaders,
      body,
      redirect: 'follow',
      // `duplex: 'half'` is required by undici when sending a streaming request body.
      ...(method === 'PUT' ? { duplex: 'half' } : {}),
    }, creds.trusted, { transfer: method === 'GET' || method === 'PUT' });

    // For file downloads (GET), stream the response back
    if (method === 'GET') {
      const headers = new Headers(PASSED_THROUGH_HEADERS);
      headers.set('Content-Type', inertContentType(response.headers.get('Content-Type')));
      headers.set('Content-Disposition', 'attachment');
      const contentLength = response.headers.get('Content-Length');
      if (contentLength) headers.set('Content-Length', contentLength);
      headers.set('X-WebDAV-Request-URI', targetUrl);

      return new NextResponse(response.body, {
        status: response.status,
        headers,
      });
    }

    // For PROPFIND, return XML with the actual request URI for href comparison
    if (method === 'PROPFIND') {
      held = listingBudget.take(mailboxOwner(creds));
      const listing = await readBodyCapped(response, MAX_PROPFIND_RESPONSE_BYTES, undefined, held ?? undefined);
      if (!listing) throw new UpstreamBodyTooLargeError(MAX_PROPFIND_RESPONSE_BYTES);
      const headers = new Headers(PASSED_THROUGH_HEADERS);
      headers.set('Content-Type', 'application/xml; charset=utf-8');
      headers.set('X-WebDAV-Request-URI', targetUrl);

      return new NextResponse(held?.respond(listing) ?? listing, {
        status: response.status,
        headers,
      });
    }

    // For other methods (MKCOL, MKCALENDAR, DELETE, MOVE, COPY, PUT), return the status.
    // The answer's body isn't read, so the transfer and its connection end here.
    await response.body?.cancel().catch(() => {});
    return new NextResponse(null, {
      status: response.status,
    });
  } catch (error) {
    held?.release();
    if (error instanceof HeldBodiesFullError) {
      return NextResponse.json({ error: 'The server is busy with other large answers, try again in a moment' }, {
        status: 503, headers: { 'Retry-After': String(HELD_BODIES_RETRY_AFTER_S) },
      });
    }
    if (error instanceof Error && error.message.startsWith('Invalid WebDAV path')) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error instanceof DisallowedUrlError) {
      logger.warn('WebDAV proxy refused non-public server address', { error: error.message });
      return NextResponse.json({ error: 'JMAP server address is not allowed' }, { status: 502 });
    }
    if (error instanceof UpstreamBodyTooLargeError) {
      logger.warn('WebDAV proxy response too large', { maxBytes: error.maxBytes });
      return NextResponse.json({ error: 'WebDAV response is too large' }, { status: 502 });
    }

    return internalServerError('WebDAV proxy error', error);
  }
}
