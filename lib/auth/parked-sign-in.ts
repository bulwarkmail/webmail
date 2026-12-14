/**
 * What a sign-in parks in the tab's sessionStorage before it leaves the page
 * (for the identity provider, or for the login page after a session ended),
 * for the callback page, the login page and the auth store to read when it
 * comes back. The key names live here only.
 */

const STATE_KEY = 'oauth_state';
const CODE_VERIFIER_KEY = 'oauth_code_verifier';
const SERVER_URL_KEY = 'oauth_server_url';
const SERVER_ID_KEY = 'oauth_server_id';
const ADD_ACCOUNT_KEY = 'oauth_add_account_mode';
const REMEMBER_KEY = 'oauth_remember';
const COOKIE_SLOT_KEY = 'oauth_cookie_slot';
const SIGN_IN_TARGET_KEY = 'oauth_reauthenticate_account';
const REDIRECT_AFTER_LOGIN_KEY = 'redirect_after_login';
const MOBILE_REDIRECT_URI_KEY = 'mobile_redirect_uri';
const MOBILE_STATE_KEY = 'mobile_state';
const SESSION_EXPIRED_KEY = 'session_expired';
const EXPIRED_DRAFTS_UNSAVED_KEY = 'session_expired_drafts_unsaved';
const PAIR_REAUTH_RESUME_KEY = 'pair_reauth_resume';
const PAIR_REAUTH_DONE_KEY = 'pair_reauth_done';
/**
 * The client the desktop app registered at a server of the user's own: the
 * token route needs it for the exchange (stores/auth/slot-credentials.ts).
 */
const DESKTOP_CLIENT_ID_KEY = 'oauth_client_id';

/** A code flow the browser runs itself, with PKCE (the provider's page, then the callback). */
interface ClientOAuthFlow {
  state: string;
  codeVerifier: string;
  /** The JMAP server the tokens are for. */
  serverUrl: string;
  /** The server-list entry with its own OAuth client, when it is one. */
  serverId?: string;
  /** Started from "Add account". */
  addAccount: boolean;
  /** "Remember me", for the code exchange. Lite keeps it with the flow it parks itself. */
  remember?: boolean;
  /** The cookie slot the refresh token goes to. */
  cookieSlot: number;
}

export function parkClientOAuthFlow(flow: ClientOAuthFlow): void {
  sessionStorage.setItem(CODE_VERIFIER_KEY, flow.codeVerifier);
  sessionStorage.setItem(STATE_KEY, flow.state);
  sessionStorage.setItem(SERVER_URL_KEY, flow.serverUrl);
  if (flow.serverId) sessionStorage.setItem(SERVER_ID_KEY, flow.serverId);
  else sessionStorage.removeItem(SERVER_ID_KEY);
  if (flow.addAccount) sessionStorage.setItem(ADD_ACCOUNT_KEY, 'true');
  if (flow.remember !== undefined) parkRemember(flow.remember);
  parkCookieSlot(flow.cookieSlot);
}

/** The state the flow left with; none means the callback is not for a flow this tab started. */
export function readClientOAuthState(): string | null {
  return sessionStorage.getItem(STATE_KEY);
}

/** What the callback redeems the code with, once the state matched. */
export function readClientOAuthFlow(): { codeVerifier: string | null; serverUrl: string | null; serverId: string | undefined } {
  return {
    codeVerifier: sessionStorage.getItem(CODE_VERIFIER_KEY),
    serverUrl: sessionStorage.getItem(SERVER_URL_KEY),
    serverId: sessionStorage.getItem(SERVER_ID_KEY) || undefined,
  };
}

/** After the code was redeemed: the flow is spent. */
export function clearClientOAuthFlow(): void {
  sessionStorage.removeItem(STATE_KEY);
  sessionStorage.removeItem(CODE_VERIFIER_KEY);
  sessionStorage.removeItem(SERVER_URL_KEY);
  sessionStorage.removeItem(SERVER_ID_KEY);
  sessionStorage.removeItem(ADD_ACCOUNT_KEY);
}

export function parkRemember(remember: boolean): void {
  sessionStorage.setItem(REMEMBER_KEY, String(remember));
}

/** "Remember me" as the sign-in parked it; true when it offered no choice. */
export function readParkedRemember(): boolean {
  return typeof window === 'undefined' || sessionStorage.getItem(REMEMBER_KEY) !== 'false';
}

export function parkCookieSlot(slot: number): void {
  sessionStorage.setItem(COOKIE_SLOT_KEY, String(slot));
}

/** The cookie slot the sign-in parked, when it is one. */
export function readParkedCookieSlot(maxSlots: number): number | null {
  // "No value" and "0" are different answers: the fallback to the next free
  // slot used to never fire, and every account overwrote slot 0's cookies.
  const raw = typeof window === 'undefined' ? null : sessionStorage.getItem(COOKIE_SLOT_KEY);
  const slot = raw !== null ? parseInt(raw, 10) : NaN;
  return !isNaN(slot) && slot >= 0 && slot < maxSlots ? slot : null;
}

/** After a successful sign-in: the next one parks its own. */
export function clearParkedSlotAndRemember(): void {
  if (typeof window === 'undefined') return;
  sessionStorage.removeItem(COOKIE_SLOT_KEY);
  sessionStorage.removeItem(REMEMBER_KEY);
}

/**
 * The account a "sign in again" is for, or none: the sign-in may then only
 * bring that account back (stores/auth/session-ownership.ts signInTarget).
 */
export function parkSignInTarget(accountId: string | null | undefined): void {
  if (accountId) sessionStorage.setItem(SIGN_IN_TARGET_KEY, accountId);
  else sessionStorage.removeItem(SIGN_IN_TARGET_KEY);
}

export function readSignInTarget(): string | null {
  return sessionStorage.getItem(SIGN_IN_TARGET_KEY);
}

export function clearSignInTarget(): void {
  sessionStorage.removeItem(SIGN_IN_TARGET_KEY);
}

/**
 * A sign-in started for the mobile or desktop app (lib/auth/mobile-handoff.ts):
 * the callback hands the result to the app instead of signing in here.
 */
export function parkMobileHandoff(redirectUri: string, state: string): void {
  try {
    sessionStorage.setItem(MOBILE_REDIRECT_URI_KEY, redirectUri);
    sessionStorage.setItem(MOBILE_STATE_KEY, state);
  } catch { /* sessionStorage unavailable */ }
}

/** The parked hand-off, as stored: the caller checks the address it names. */
export function readMobileHandoff(): { redirectUri: string | null; state: string | null } {
  try {
    return { redirectUri: sessionStorage.getItem(MOBILE_REDIRECT_URI_KEY), state: sessionStorage.getItem(MOBILE_STATE_KEY) };
  } catch {
    return { redirectUri: null, state: null };
  }
}

export function clearMobileHandoff(): void {
  try {
    sessionStorage.removeItem(MOBILE_REDIRECT_URI_KEY);
    sessionStorage.removeItem(MOBILE_STATE_KEY);
  } catch { /* ignore */ }
}

/** Where the user was when the session ended, for the sign-in to return to. */
export function parkRedirectAfterLogin(path: string): void {
  sessionStorage.setItem(REDIRECT_AFTER_LOGIN_KEY, path);
}

export function forgetRedirectAfterLogin(): void {
  sessionStorage.removeItem(REDIRECT_AFTER_LOGIN_KEY);
}

export function hasRedirectAfterLogin(): boolean {
  try {
    return !!sessionStorage.getItem(REDIRECT_AFTER_LOGIN_KEY);
  } catch {
    return false;
  }
}

/** The parked path, once: or `fallback` when there is none or storage is unavailable. */
export function takeRedirectAfterLogin(fallback: string): string {
  try {
    const saved = sessionStorage.getItem(REDIRECT_AFTER_LOGIN_KEY);
    if (saved) {
      sessionStorage.removeItem(REDIRECT_AFTER_LOGIN_KEY);
      return saved;
    }
  } catch { /* sessionStorage may be unavailable */ }
  return fallback;
}

/** Only while the desktop app's browser sign-in redeems its code. */
export function parkDesktopClientId(clientId: string): void {
  sessionStorage.setItem(DESKTOP_CLIENT_ID_KEY, clientId);
}

export function clearDesktopClientId(): void {
  sessionStorage.removeItem(DESKTOP_CLIENT_ID_KEY);
}

export function readDesktopClientId(): string | null {
  return sessionStorage.getItem(DESKTOP_CLIENT_ID_KEY);
}

/**
 * Linking a device sent the user to the provider for a fresh sign-in. The
 * callback takes the re-auth route only for this state: a flag left behind
 * by an abandoned round trip must not capture a later login.
 */
export function parkPairReauthResume(state: string): void {
  try {
    sessionStorage.setItem(PAIR_REAUTH_RESUME_KEY, state);
  } catch { /* sessionStorage unavailable */ }
}

/**
 * True when the answer the callback got belongs to the fresh sign-in that
 * linking a device started. The parked state is gone afterwards either way.
 */
export function takePairReauthResume(state: string | null): boolean {
  try {
    const parked = sessionStorage.getItem(PAIR_REAUTH_RESUME_KEY);
    if (parked === null) return false;
    sessionStorage.removeItem(PAIR_REAUTH_RESUME_KEY);
    return !!state && parked === state;
  } catch {
    return false;
  }
}

export function markPairReauthDone(): void {
  try { sessionStorage.setItem(PAIR_REAUTH_DONE_KEY, '1'); } catch { /* unavailable */ }
}

/** The callback finished the fresh sign-in: the pairing picks up where it left off. */
export function pairReauthDone(): boolean {
  try {
    return sessionStorage.getItem(PAIR_REAUTH_DONE_KEY) === '1';
  } catch {
    return false;
  }
}

export function clearPairReauthDone(): void {
  try { sessionStorage.removeItem(PAIR_REAUTH_DONE_KEY); } catch { /* unavailable */ }
}

/** The session ended without the user signing out: the login page says so. */
export function parkSessionExpired(): void {
  try {
    sessionStorage.setItem(SESSION_EXPIRED_KEY, 'true');
  } catch { /* noop */ }
}

/** An expired session could not save every open message: the login page says so. */
export function parkExpiredDraftsUnsaved(): void {
  try {
    sessionStorage.setItem(EXPIRED_DRAFTS_UNSAVED_KEY, 'true');
  } catch { /* noop */ }
}

/** What an ended session parked for the login page, once. */
export function takeSessionExpiry(): { expired: boolean; draftsUnsaved: boolean } {
  const result = { expired: false, draftsUnsaved: false };
  try {
    if (sessionStorage.getItem(SESSION_EXPIRED_KEY) === 'true') {
      result.expired = true;
      sessionStorage.removeItem(SESSION_EXPIRED_KEY);
    }
    if (sessionStorage.getItem(EXPIRED_DRAFTS_UNSAVED_KEY) === 'true') {
      result.draftsUnsaved = true;
      sessionStorage.removeItem(EXPIRED_DRAFTS_UNSAVED_KEY);
    }
  } catch { /* sessionStorage unavailable */ }
  return result;
}
