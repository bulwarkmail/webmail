/** `url` without the slashes it ends in, so `https://x/` and `https://x` compare equal. */
export function withoutTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}

/** A typed or configured `url` without blanks around it and without the slashes it ends in. */
export function trimUrl(url: string): string {
  return withoutTrailingSlashes(url.trim());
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

/** The host name in `url` in lower case, null when it is no URL. */
export function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/** What to show for an address: its host, or the whole text where it has none (an app scheme, no URL at all). */
export function hostOrText(address: string): string {
  try {
    return new URL(address).hostname || address;
  } catch {
    return address;
  }
}
