/**
 * The `picture` claim (OpenID Connect Core 5.1) of an id token: the profile
 * photo the identity provider keeps for whoever signed in, shown as the
 * avatar of their own address (#2118).
 *
 * The token is the one the token route stored for the slot's sign-out, as it
 * came from the provider's token endpoint, so its payload is read without
 * checking the signature, like the account name at /api/auth/sso/complete.
 * Only an https URL is kept: the browser loads it, and nothing else (http,
 * data:, javascript:) belongs in an avatar from outside.
 */
export function idTokenPicture(idToken: string | undefined): string | null {
  if (!idToken) return null;
  try {
    const claims: unknown = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8'));
    if (!claims || typeof claims !== 'object') return null;
    const picture = (claims as Record<string, unknown>).picture;
    if (typeof picture !== 'string') return null;
    const url = new URL(picture);
    return url.protocol === 'https:' ? url.href : null;
  } catch {
    // Not a JWT, or a picture that isn't a URL.
    return null;
  }
}
