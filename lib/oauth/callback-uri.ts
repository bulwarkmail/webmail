/**
 * The redirect URI the webmail's OAuth sign-in sends for `locale`:
 * `<origin><base path>/<locale>/auth/callback`. The locale is in the path in
 * every NEXT_PUBLIC_LOCALE_PREFIX mode, so the identity provider needs one
 * per language. A build with NEXT_PUBLIC_BASE_PATH serves them under that
 * path (#1551).
 */
export function oauthCallbackUri(origin: string, locale: string): string {
  const basePath = (process.env.NEXT_PUBLIC_BASE_PATH ?? '').replace(/\/+$/, '');
  return `${origin.replace(/\/+$/, '')}${basePath}/${locale}/auth/callback`;
}
