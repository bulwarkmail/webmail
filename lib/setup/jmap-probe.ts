import { discoveredStalwartFloor } from '@/lib/oauth/stalwart-floor';
import { readTextCapped, TYPED_SERVER_DOCUMENT_MAX_BYTES } from '@/lib/security/capped-body';
import { withoutTrailingSlashes } from '@/lib/http-url';
import { classifyProbeError, type ProbeFailure } from './probe-error';

/** The setup wizard's look at a JMAP server from Bulwark's own server. */

const JMAP_ENDPOINTS = ['/.well-known/jmap', '/jmap/session', '/jmap'];
const FETCH_TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 3;

export type JmapProbe =
  /** A JMAP server: it showed its session, or asked for a login the way JMAP does (401). */
  | { status: 'jmap_detected' }
  /** Stalwart, but older than Bulwark signs in to (1.0.3). */
  | { status: 'too_old' }
  /** A web page's password prompt stands in front of the JMAP address. */
  | { status: 'login_in_front'; host: string }
  | { status: 'reachable_no_jmap'; httpStatus: number; message: string }
  | { status: 'unreachable'; reason: ProbeFailure; host: string; message: string };

interface Answer {
  status: number;
  ok: boolean;
  type: string;
  /** The server says how to sign in, as every JMAP server does with a 401 (RFC 9110). */
  login: boolean;
  body: string;
}

/**
 * Follow redirects by hand and only towards the same host (path / trailing
 * slash fixes) or an https upgrade of it. The wizard's server is allowed to
 * be private (it usually is - docker-internal Stalwart), but a probe URL must
 * not be steerable at some *other* internal host via a redirect chain.
 */
async function ask(url: string, method: 'GET' | 'HEAD'): Promise<Answer> {
  let current = new URL(url);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetch(current, { method, redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!location) {
      const body = method === 'HEAD' ? '' : await readTextCapped(res, TYPED_SERVER_DOCUMENT_MAX_BYTES);
      return { status: res.status, ok: res.ok, type: res.headers.get('content-type') ?? '', login: res.headers.has('www-authenticate'), body };
    }
    const next = new URL(location, current);
    const sameHost = next.host === current.host && next.protocol === current.protocol;
    const httpsUpgrade = next.protocol === 'https:' && next.hostname === current.hostname;
    if (!sameHost && !httpsUpgrade) {
      throw new Error(`Redirected to a different host (${next.host})`);
    }
    await res.body?.cancel().catch(() => {});
    current = next;
  }
  throw new Error('Too many redirects');
}

function looksLikeJmapSession(body: string): boolean {
  return /"capabilities"|"apiUrl"|"downloadUrl"|"urn:ietf:params:jmap/i.test(body);
}

/** Whether `base` says itself that it is a Stalwart older than 1.0.3. */
async function isTooOldStalwart(base: string): Promise<boolean> {
  try {
    const answer = await ask(`${base}/.well-known/oauth-authorization-server`, 'GET');
    return answer.ok && discoveredStalwartFloor(JSON.parse(answer.body)) === 'too_old';
  } catch {
    return false;
  }
}

export async function probeJmapServer(url: string): Promise<JmapProbe> {
  const base = withoutTrailingSlashes(url);
  const { host, hostname } = new URL(url);
  let loginPage = false;
  const unreachable = (error: unknown): JmapProbe => ({
    status: 'unreachable',
    // What went wrong, so the wizard can say what to fix; the message
    // stays for logs and older clients.
    reason: classifyProbeError(error, hostname),
    host,
    message: error instanceof Error ? error.message : 'Connection failed',
  });

  for (const endpoint of JMAP_ENDPOINTS) {
    let answer: Answer;
    try {
      answer = await ask(base + endpoint, 'GET');
    } catch (error) {
      // No connection at all: the other paths would only take as long again.
      const failed = unreachable(error);
      if (failed.status === 'unreachable' && failed.reason !== 'redirect' && failed.reason !== 'other') return failed;
      continue;
    }
    // Without a login a JMAP server answers 401 and says how to sign in. A
    // page of HTML with it is the prompt of the web server in front, which no
    // mail login passes.
    if (answer.status === 401 && /html/i.test(answer.type)) {
      loginPage = true;
      continue;
    }
    const asksForLogin = answer.status === 401 && answer.login;
    if (asksForLogin || (answer.ok && looksLikeJmapSession(answer.body))) {
      if (await isTooOldStalwart(base)) return { status: 'too_old' };
      return { status: 'jmap_detected' };
    }
  }
  if (loginPage) return { status: 'login_in_front', host };

  // No JMAP session found. Was the server even reachable?
  try {
    const answer = await ask(base, 'HEAD');
    return {
      status: 'reachable_no_jmap',
      httpStatus: answer.status,
      message:
        'Server responded but no JMAP session was found at standard paths. ' +
        'This is OK if a reverse proxy routes JMAP separately.',
    };
  } catch (error) {
    return unreachable(error);
  }
}
