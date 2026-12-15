import { isBasicAuthHeader } from '@/lib/auth/password-sign-in';
import { fetchJmapServer, isTrustedJmapServerUrl } from '@/lib/stalwart/server-fetch';
import { isStoredCredentialRefused, storedCredentialWorkedLately } from '@/lib/stalwart/stored-credential-budget';
import { logger } from '@/lib/logger';
import { errorMessage } from '@/lib/error-message';

/** What the mail server says about a stored password right now. */
export type CredentialLiveness = 'valid' | 'refused' | 'unreachable';

/**
 * Whether a password kept in a cookie still signs in, for routes that take
 * the cookie as proof of identity without contacting the mail server
 * themselves (settings sync). Without this, revoking an app password at the
 * mail server left the settings it had signed in to readable and writable
 * for as long as the cookie lived (GHSA-pgpj-r2xr-985r).
 *
 * A credential seen working within the budget's window (15 minutes, any
 * replica with a shared store) is taken as is, so this costs at most one
 * session request per window. One the server refused lately is refused
 * without asking again; any other is checked with a session request that
 * goes through the stored-credential budget like every replayed credential.
 * Bearer tokens are left alone: they expire on their own and the client
 * writes a new context with each renewal.
 */
export async function storedCredentialLiveness(serverUrl: string, authHeader: string): Promise<CredentialLiveness> {
  if (!isBasicAuthHeader(authHeader)) return 'valid';
  if (await isStoredCredentialRefused(authHeader)) return 'refused';
  if (await storedCredentialWorkedLately(authHeader)) return 'valid';

  const base = serverUrl.replace(/\/+$/, '');
  try {
    const response = await fetchJmapServer(
      `${base}/.well-known/jmap`,
      { headers: { Authorization: authHeader } },
      await isTrustedJmapServerUrl(base),
    );
    // The body isn't needed; release the connection.
    await response.body?.cancel().catch(() => {});
    if (response.status === 401 || response.status === 403) return 'refused';
    return response.ok ? 'valid' : 'unreachable';
  } catch (error) {
    logger.warn('Stored credential check failed: mail server unreachable', {
      error: errorMessage(error),
    });
    return 'unreachable';
  }
}
