export const SESSION_COOKIE = 'jmap_session';
export const SESSION_COOKIE_MAX_AGE = 30 * 24 * 60 * 60;

/** Get the cookie name for a given account slot. Slot 0 uses the legacy name. */
export function sessionCookieName(slot: number): string {
  return slot === 0 ? SESSION_COOKIE : `${SESSION_COOKIE}_${slot}`;
}

/**
 * Where a token sign-in puts the slot's remembered session until its own
 * session is up (lib/oauth/provider-sign-in-cookies.ts).
 */
export function asideSessionCookieName(slot: number): string {
  return slot === 0 ? 'jmap_aside' : `jmap_aside_${slot}`;
}

const STALWART_AUTH_CONTEXT_COOKIE = 'jmap_stalwart_ctx';

/** The slot's sign-in context (lib/stalwart/auth-context.ts). */
export function stalwartAuthContextCookieName(slot: number): string {
  return slot === 0 ? STALWART_AUTH_CONTEXT_COOKIE : `${STALWART_AUTH_CONTEXT_COOKIE}_${slot}`;
}
