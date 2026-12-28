/** `response`, marked as not to be kept by any cache unless it says how it may be cached itself. */
export function withoutCaching<T extends Response>(response: T): T {
  if (response.headers.has('cache-control')) return response;
  try {
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch {
    // Another server's answer passed on as it is: its headers can't be changed.
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', 'no-store');
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers }) as T;
  }
}

/**
 * A route handler whose answers depend on who is asking. All of them say
 * `Cache-Control: no-store`, refusals and errors included: without it a proxy
 * in front that caches what carries no instructions could hand one user's
 * answer to the next. An answer that sets its own Cache-Control keeps it.
 */
export function noStore<Args extends unknown[], R extends Response>(
  handler: (...args: Args) => R | Promise<R>,
): (...args: Args) => Promise<R> {
  return async (...args) => withoutCaching(await handler(...args));
}
