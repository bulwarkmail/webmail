import { afterEach, describe, expect, it, vi } from 'vitest';
import { mailProxyReachable, reachFromBrowser } from '@/lib/setup/browser-reach';

// After the sign-in the browser talks to the mail server itself, so the
// wizard asks from the browser too.

const page = (origin: string) => ({ origin, dev: false });
afterEach(() => vi.unstubAllGlobals());

/** A browser: `cors` and `noCors` say whether such a request gets an answer. */
function browser(cors: number | null, noCors = true) {
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    if (init.mode === 'no-cors' ? !noCors : cors === null) throw new TypeError('Failed to fetch');
    return { status: cors ?? 0 } as Response;
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('reachFromBrowser', () => {
  it('sends no login, and asks for permission the way the sign-in does', async () => {
    const fetch = browser(401);
    expect(await reachFromBrowser('https://mail.example.com/', page('https://webmail.example.com'))).toBe('ok');
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('https://mail.example.com/.well-known/jmap');
    expect(init.credentials).toBe('omit');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
  });

  it('tells a server that keeps other websites out from one that is not there', async () => {
    browser(null, true);
    expect(await reachFromBrowser('https://mail.example.com', page('https://webmail.example.com'))).toBe('cors');
    browser(null, false);
    expect(await reachFromBrowser('https://mail.example.com', page('https://webmail.example.com'))).toBe('unreachable');
  });

  it('takes a refusal by the content policy, reported after the requests failed, for no fault of the server', async () => {
    const report = (blockedURI: string) => setTimeout(() => {
      document.dispatchEvent(Object.assign(new Event('securitypolicyviolation'), { blockedURI, disposition: 'enforce' }));
    }, 20);
    browser(null, false);
    report('https://mail.example.com/.well-known/jmap');
    expect(await reachFromBrowser('https://mail.example.com', page('https://webmail.example.com'))).toBe('ok');
    // About another address: this one is still not there.
    report('https://elsewhere.example.com/.well-known/jmap');
    expect(await reachFromBrowser('https://mail.example.com', page('https://webmail.example.com'))).toBe('unreachable');
  });

  it('knows without asking what the browser blocks', async () => {
    const fetch = browser(401);
    expect(await reachFromBrowser('http://mail.example.com', page('https://webmail.example.com'))).toBe('mixed_content');
    expect(await reachFromBrowser('http://mail.example.com:8080', page('http://localhost:3000'))).toBe('plain_http');
    expect(fetch).not.toHaveBeenCalled();
    // The same address is no other server.
    expect(await reachFromBrowser('http://localhost:3000', page('http://localhost:3000'))).toBe('ok');
  });
});

it('mailProxyReachable only takes a JMAP server\'s 401', async () => {
  browser(401);
  expect(await mailProxyReachable('https://mail.example.com')).toBe(true);
  for (const status of [200, 404, null]) {
    browser(status);
    expect(await mailProxyReachable('https://mail.example.com')).toBe(false);
  }
});
