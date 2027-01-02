/**
 * The chosen default sender identity kept in the account's private Inbox
 * metadata (`org.bulwarkmail.preferred-identity`), next to the settings the
 * account carries on the mail server. It follows the account to other
 * browsers and exists on servers without /api/settings (Lite).
 *
 * Pure: the format. stores/identity-preference does the requests and keeps
 * the browser's copy in step.
 */

export const PREFERRED_IDENTITY_METADATA_KEY = 'preferred-identity';

export interface PreferredIdentityMetadata {
  id: string;
}

/** The identity id an Inbox's Bulwark entries name as the default, or null when none is kept. */
export function preferredIdentityFromMetadata(entries: Record<string, unknown> | null | undefined): string | null {
  const value = entries?.[PREFERRED_IDENTITY_METADATA_KEY];
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const id = (value as Record<string, unknown>).id;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

/** The account metadata value for the default sender; null removes the entry. */
export function preferredIdentityMetadataValue(identityId: string | null): PreferredIdentityMetadata | null {
  return identityId ? { id: identityId } : null;
}
