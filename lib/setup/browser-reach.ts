import { parseHttpUrl, withoutTrailingSlashes } from '@/lib/http-url';

/**
 * Whether this browser can talk to a JMAP server from Bulwark's page. After
 * the sign-in mail goes straight between the two, so a server that only
 * Bulwark's own server reaches ends in a failed login.
 */
export type BrowserReach =
  | 'ok'
  /** Bulwark is on https and the server on http: browsers block that. */
  | 'mixed_content'
  /** Both on http, at different addresses: Bulwark's content policy blocks that. */
  | 'plain_http'
  /** The server answers, but doesn't let other websites read the answer. */
  | 'cors'
  /** No answer: the name, the network or the certificate. */
  | 'unreachable';

const TIMEOUT_MS = 8000;
/** Chromium reports a request its policy refused only after the request has failed. */
const VIOLATION_WAIT_MS = 500;

export interface ReachPage {
  origin: string;
  /** Development builds may connect to plain http anywhere. */
  dev: boolean;
}

export async function reachFromBrowser(
  serverUrl: string,
  page: ReachPage = { origin: window.location.origin, dev: process.env.NODE_ENV === 'development' },
): Promise<BrowserReach> {
  const url = parseHttpUrl(serverUrl.trim());
  if (!url) return 'unreachable';
  if (url.protocol === 'http:' && url.origin !== page.origin && !page.dev) {
    return page.origin.startsWith('https:') ? 'mixed_content' : 'plain_http';
  }
  const target = `${withoutTrailingSlashes(serverUrl.trim())}/.well-known/jmap`;

  // A stricter content policy (no third-party traffic) doesn't know the
  // server before it is saved. That says nothing about the server.
  let policyRefused = () => {};
  const refusedByPolicy = new Promise<boolean>((resolve) => { policyRefused = () => resolve(true); });
  const onViolation = (event: SecurityPolicyViolationEvent) => {
    if (event.disposition !== 'report' && parseHttpUrl(event.blockedURI)?.origin === url.origin) policyRefused();
  };
  document.addEventListener('securitypolicyviolation', onViolation);
  try {
    // The content type makes the browser ask for permission first, as it
    // does for the login. No login goes along: it would count as a failed one.
    await fetch(target, {
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return 'ok';
  } catch {
    // Without asking for permission the answer can't be read, only that there is one.
    try {
      await fetch(target, { mode: 'no-cors', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
      return 'cors';
    } catch {
      const reported = await Promise.race([
        refusedByPolicy,
        new Promise<boolean>((resolve) => { setTimeout(() => resolve(false), VIOLATION_WAIT_MS); }),
      ]);
      return reported ? 'ok' : 'unreachable';
    }
  } finally {
    document.removeEventListener('securitypolicyviolation', onViolation);
  }
}

/**
 * Whether the web server in front of `origin` hands JMAP on to the mail
 * proxy: only a JMAP server answers 401 there. Bulwark's own pages and a web
 * server's 404 mean the paths still go elsewhere.
 */
export async function mailProxyReachable(origin: string): Promise<boolean> {
  try {
    const res = await fetch(`${withoutTrailingSlashes(origin)}/.well-known/jmap`, {
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return res.status === 401;
  } catch {
    return false;
  }
}
