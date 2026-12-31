import { RequestCookies } from 'next/dist/server/web/spec-extension/cookies';
import { appendMutableCookies, MutableRequestCookiesAdapter } from 'next/dist/server/web/spec-extension/adapters/request-cookies';

/**
 * Next's own cookie store for one request, for tests that look at the
 * Set-Cookie headers a route sends:
 *
 *   vi.mock('next/headers', async () => (await import('./helpers/next-cookies')).nextHeaders());
 */
let store = open({});

function open(cookies: Record<string, string>) {
  const cookie = Object.entries(cookies).map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('; ');
  return MutableRequestCookiesAdapter.wrap(new RequestCookies(new Headers(cookie ? { cookie } : {})));
}

/** The next request brings these cookies. */
export function requestWith(cookies: Record<string, string>): void {
  store = open(cookies);
}

/** The Set-Cookie headers of the answer, as Next puts them together. */
export function setCookieHeaders(response: Response): string[] {
  const headers = new Headers(response.headers);
  appendMutableCookies(headers, store);
  return headers.getSetCookie();
}

export function nextHeaders() {
  return { cookies: async () => store, headers: async () => new Headers() };
}
