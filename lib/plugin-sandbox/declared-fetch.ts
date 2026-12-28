/**
 * Requests to the servers a plugin declared in httpOrigins. The page may
 * reach any https host, and fetch() follows a redirect before it says where
 * it leads. So these requests are made from an empty frame of the page whose
 * own policy names those servers and nothing else: the browser holds every
 * hop of a redirect against it, and one that leaves them is never sent. A
 * redirect among them works (Libravatar answers most lookups with one).
 *
 * One frame per set of servers, kept while the page is open.
 */
import { originInHttpOrigins } from './http-origins';
import { sanitizeHttpOrigins } from '../extension-origins';

/** The server sent the request on to an address the plugin didn't declare. */
export class RedirectedOutsideError extends Error {
  /** `origin` is where it leads, when the browser says so. */
  constructor(origin = 'an address') {
    super(`Request was redirected to ${origin}, which is not in plugin httpOrigins allowlist`);
    this.name = 'RedirectedOutsideError';
  }
}

interface RequestFrame {
  window: Window & { fetch?: typeof fetch };
  /** Requests the frame's policy stopped since the page loaded. */
  blocked: number;
}

const frames = new Map<string, Promise<RequestFrame>>();
/** The word about a stopped request can come just after its failure. */
const VIOLATION_GRACE_MS = 50;

export function requestFrameDocument(httpOrigins: readonly string[]): string {
  // Checked again here: what goes into the markup is a plain origin.
  const connect = sanitizeHttpOrigins([...httpOrigins]).join(' ') || "'none'";
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src ${connect}"><title></title>`;
}

function requestFrame(httpOrigins: readonly string[]): Promise<RequestFrame> {
  const key = [...httpOrigins].sort().join(' ');
  let made = frames.get(key);
  if (!made) {
    made = new Promise((resolve) => {
      const iframe = document.createElement('iframe');
      iframe.hidden = true;
      iframe.tabIndex = -1;
      iframe.setAttribute('aria-hidden', 'true');
      iframe.dataset.pluginRequests = '';
      iframe.addEventListener('load', () => {
        const frame: RequestFrame = { window: iframe.contentWindow as RequestFrame['window'], blocked: 0 };
        iframe.contentDocument?.addEventListener('securitypolicyviolation', () => { frame.blocked++; });
        resolve(frame);
      }, { once: true });
      iframe.srcdoc = requestFrameDocument(httpOrigins);
      document.body.appendChild(iframe);
    });
    frames.set(key, made);
  }
  return made;
}

/** fetch() for a plugin, held to its httpOrigins at every hop. `url` is one of them already. */
export async function fetchDeclared(httpOrigins: readonly string[], url: URL, init: RequestInit): Promise<Response> {
  const frame = await requestFrame(httpOrigins);
  const blockedBefore = frame.blocked;
  let res: Response;
  try {
    res = typeof frame.window.fetch === 'function'
      ? await frame.window.fetch(url.toString(), { ...init, redirect: 'follow' })
      // Every browser has it. Without the frame's policy no redirect is followed.
      : await fetch(url.toString(), { ...init, redirect: 'error' });
  } catch (err) {
    if (init.signal?.aborted || typeof frame.window.fetch !== 'function') throw err;
    await new Promise((resolve) => setTimeout(resolve, VIOLATION_GRACE_MS));
    throw frame.blocked > blockedBefore ? new RedirectedOutsideError() : err;
  }
  // A policy's `*.` covers any depth; httpOrigins mean one label.
  if (res.url) {
    let finalUrl: URL | null = null;
    try { finalUrl = new URL(res.url); } catch { /* opaque */ }
    if (!finalUrl || !originInHttpOrigins(finalUrl, httpOrigins)) {
      void res.body?.cancel().catch(() => {});
      throw new RedirectedOutsideError(finalUrl?.origin);
    }
  }
  return res;
}
