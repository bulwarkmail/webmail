import { configManager } from '@/lib/admin/config-manager';

/**
 * Whether this deployment takes passwords at all. With OAUTH_ONLY (and no
 * password fallback link) the identity provider is the only way in, so every
 * route that turns a password or a Basic credential into a session refuses
 * it, not just the sign-in form (GHSA-pgpj-r2xr-985r). Call after
 * configManager.ensureLoaded().
 */
export function passwordSignInDisabled(): boolean {
  return configManager.get<boolean>('oauthEnabled', false)
    && configManager.get<boolean>('oauthOnly', false)
    && !configManager.get<boolean>('oauthPasswordFallbackEnabled', false);
}

/** Whether an Authorization header carries a password (HTTP Basic). */
export function isBasicAuthHeader(authHeader: string): boolean {
  return /^basic\s/i.test(authHeader.trim());
}
