/**
 * The built-in outside hosts of the webmail, shared by the server and the
 * browser. The registry with the admin-facing descriptions is
 * lib/admin/outgoing-hosts-registry.ts.
 */

/** Exact host names of the built-in outside hosts (the registry repeats them; a test keeps both equal). */
export const BUILT_IN_HOSTNAMES: readonly string[] = [
  'telemetry.bulwarkmail.org',
  'version.telemetry.bulwarkmail.org',
  'license.bulwarkmail.org',
  'notifications.relay.bulwarkmail.org',
  'extensions.bulwarkmail.org',
  'connector.bulwarkmail.org',
  'icons.duckduckgo.com',
  'www.google.com',
  'www.openstreetmap.org',
  'cartes.app',
  'randomuser.me',
  'img.freepik.com',
  'redirector.gvt1.com',
];

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
}

/** Whether a URL points at one of the built-in outside hosts. */
export function isBuiltInHost(url: string): boolean {
  const host = hostnameOf(url);
  return !!host && BUILT_IN_HOSTNAMES.includes(host);
}
