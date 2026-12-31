import { decryptPayload, encryptPayload } from '@/lib/auth/crypto';
import { getCookieOptions } from '@/lib/oauth/cookie-config';
import { IMPERSONATION_MARKER_MAX_AGE_SECONDS } from './marker-cookie';

/**
 * Remembers which app password an impersonation handoff minted, so signing
 * out can revoke it instead of leaving it valid until it expires.
 * Impersonation always lands in slot 0, so one cookie is enough.
 */
export const IMPERSONATION_GRANT_COOKIE = 'jmap_impersonation';

/** For IMPERSONATION_MARKER_COOKIE, which the page reads (marker-cookie.ts). */
export function impersonationMarkerOptions() {
  return { ...getCookieOptions(), httpOnly: false, maxAge: IMPERSONATION_MARKER_MAX_AGE_SECONDS };
}

export interface ImpersonationGrant {
  serverUrl: string;
  mailbox: string;
  credentialId: string;
}

export function sealImpersonationGrant(grant: ImpersonationGrant): string {
  return encryptPayload({ ...grant }, 'impersonation-grant');
}

export function openImpersonationGrant(token: string | undefined): ImpersonationGrant | null {
  if (!token) return null;
  const payload = decryptPayload(token, 'impersonation-grant');
  if (!payload) return null;
  const { serverUrl, mailbox, credentialId } = payload;
  if (typeof serverUrl !== 'string' || typeof mailbox !== 'string' || typeof credentialId !== 'string') {
    return null;
  }
  return { serverUrl, mailbox, credentialId };
}
