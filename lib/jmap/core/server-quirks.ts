/**
 * How servers in the field differ from the letter of RFC 8620, in one place.
 * Each switch is on by default; a client for a server that doesn't need one
 * turns it off through JmapCoreHooks.quirks.
 */

export interface ServerQuirks {
  /**
   * Replay a request the server refused for being one too many in parallel
   * (400 jmap:error:limit / maxConcurrentRequests), after a short back-off.
   */
  replayConcurrencyRefusals: boolean;
  /** Read a 403 problem document with a detail as this login refused for good. */
  loginRefusalDocument: boolean;
  /**
   * Ask for the session again at the URL a redirect ended at, when the
   * redirected answer lost the credentials (Safari drops the Authorization
   * header on a cross-origin redirect).
   */
  retryRedirectedSession: boolean;
}

export const DEFAULT_SERVER_QUIRKS: ServerQuirks = {
  replayConcurrencyRefusals: true,
  loginRefusalDocument: true,
  retryRedirectedSession: true,
};

/**
 * A 403 that refuses this login for good: Stalwart's problem document for a
 * deleted account or a removed credential. Its IP block answers with the bare
 * reason phrase as the detail and lifts again, and a gateway's JSON 403 isn't
 * a problem document, so neither stops the client.
 */
export async function isLoginRefusal(response: Response): Promise<boolean> {
  if (!(response.headers.get('content-type') ?? '').toLowerCase().includes('problem+json')) return false;
  const body = await response.clone().json().catch(() => null) as { status?: unknown; detail?: unknown } | null;
  return body?.status === 403 && typeof body.detail === 'string' && body.detail !== 'Forbidden';
}

/**
 * RFC 8620 §3.6.1 limit error naming the server's parallel-request ceiling.
 * Stalwart refuses the surplus of a burst with 400 jmap:error:limit /
 * maxConcurrentRequests BEFORE any method runs, so the request is safe to
 * replay - even a /set.
 */
export function isConcurrentRequestRefusal(status: number, body: string): boolean {
  return limitRefused(status, body) === 'maxConcurrentRequests';
}

/** The same for an upload, which has a ceiling of its own besides (maxConcurrentUpload). */
export function isConcurrentUploadRefusal(status: number, body: string): boolean {
  return ['maxConcurrentRequests', 'maxConcurrentUpload'].includes(limitRefused(status, body) ?? '');
}

function limitRefused(status: number, body: string): string | null {
  if (status !== 400) return null;
  try {
    const parsed = JSON.parse(body) as { type?: unknown; limit?: unknown } | null;
    return parsed?.type === 'urn:ietf:params:jmap:error:limit' && typeof parsed.limit === 'string' ? parsed.limit : null;
  } catch {
    return null;
  }
}

/** Base back-off per attempt when the server refuses a request for being one too many in parallel. */
export const CONCURRENT_REQUEST_RETRY_DELAYS_MS = [200, 400, 800, 1600, 3200, 3200];
