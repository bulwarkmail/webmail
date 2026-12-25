/** `url` without the slashes it ends in, so `https://x/` and `https://x` compare equal. */
export function withoutTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}

/** `value` as a URL when it is an absolute http or https one, else null. */
export function parseHttpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

/** The origin of an http(s) address without a user name or password, else null. */
export function httpOrigin(value: string): string | null {
  const url = parseHttpUrl(value);
  return url && !url.username && !url.password ? url.origin : null;
}
