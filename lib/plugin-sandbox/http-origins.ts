// The servers a plugin declared in httpOrigins, as every check that reads
// them matches an address: https only, the same port, and
// `https://*.example.org` for exactly one more label.

/** Whether `url` is on one of the origins in `httpOrigins`. */
export function originInHttpOrigins(url: URL, httpOrigins: readonly string[]): boolean {
  if (url.protocol !== 'https:') return false;
  for (const entry of httpOrigins) {
    let parsed: URL;
    try { parsed = new URL(entry.replace('*.', '')); } catch { continue; }
    if (parsed.protocol !== 'https:') continue;
    if ((url.port || '') !== (parsed.port || '')) continue;
    if (entry.includes('*.')) {
      const suffix = '.' + parsed.hostname.toLowerCase();
      const host = url.hostname.toLowerCase();
      if (host.endsWith(suffix)) {
        const prefix = host.slice(0, host.length - suffix.length);
        if (prefix.length > 0 && !prefix.includes('.')) return true;
      }
    } else if (url.hostname.toLowerCase() === parsed.hostname.toLowerCase()) {
      return true;
    }
  }
  return false;
}
