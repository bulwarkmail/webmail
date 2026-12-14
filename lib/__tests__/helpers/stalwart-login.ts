/**
 * Stalwart's answer to a POST /api/auth that signs in: the redirect location
 * of the authorization request in `body.query`, carrying `code` and the
 * request's own state.
 */
export function stalwartAuthenticated(requestBody: unknown, code: string): Record<string, unknown> {
  const body = JSON.parse(String(requestBody ?? '{}')) as { query?: string };
  const query = new URLSearchParams(body.query ?? '');
  const location = new URL(query.get('redirect_uri') || 'http://127.0.0.1/callback');
  location.searchParams.set('code', code);
  location.searchParams.set('state', query.get('state') ?? '');
  return { type: 'authenticated', location: location.toString() };
}
