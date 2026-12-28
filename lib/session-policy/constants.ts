/**
 * What the sign-in routes answer (`error`) when they refuse a session that
 * reached the organisation's maximum length. The server (lib/auth/session-age.ts)
 * and the browser (stores/auth/slot-credentials.ts, stores/auth/login-errors.ts) both read it from here.
 */
export const SESSION_TOO_OLD = 'session_expired';

/**
 * Renewing a slot's token: the page sends the sign-in time it knows the slot
 * by, and the token route answers 409 with `error` below, before it renews
 * anything, when the slot holds a later sign-in.
 */
export const SIGNED_IN_AT_HEADER = 'X-Signed-In-At';
export const OTHER_SIGN_IN = 'other_sign_in';
