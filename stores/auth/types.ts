import { JMAPClient } from '@/lib/jmap/client';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { AccountRemovalReason } from '@/stores/account-store';
import type { Identity } from '@/lib/jmap/types';

/** The auth store's state and actions, and the setter and getter its parts get. */

export type WebAppHandoffOutcome =
  | { kind: 'ok' }
  | { kind: 'wrong_code'; triesLeft: number }
  | { kind: 'not_ready' }
  | { kind: 'expired' }
  | { kind: 'failed'; reason?: 'server_too_old' };

export interface AuthState {
  isAuthenticated: boolean;
  isLoading: boolean;
  error: string | null;
  /** With the error `too_many_attempts`: when the server takes a sign-in again (epoch ms), null when it didn't say. */
  signInRetryAt: number | null;
  isRateLimited: boolean;
  rateLimitUntil: number | null;
  serverUrl: string | null;
  username: string | null;
  client: IJMAPClient | null;
  identities: Identity[];
  primaryIdentity: Identity | null;
  authMode: 'basic' | 'oauth' | 'token';
  rememberMe: boolean;
  accessToken: string | null;
  tokenExpiresAt: number | null;
  connectionLost: boolean;
  activeAccountId: string | null;
  isDemoMode: boolean;
  /**
   * Bumped when background account restoration finishes connecting clients
   * after the UI already unblocked, so effects that bind per-client handlers
   * (push notifications) re-run over the now-complete client set.
   */
  connectedAccountsRevision: number;
  /**
   * True while the logins other than the one on screen are still being
   * restored after a load, so views that span every login (the unified
   * mailbox) can say they are not complete yet.
   */
  restoringAccounts: boolean;

  login: (serverUrl: string, username: string, password: string, totp?: string, rememberMe?: boolean, accountId?: string) => Promise<boolean>;
  /**
   * Sign in with an access token instead of a password (Bearer auth), for
   * servers that hand out API tokens, such as Fastmail. The token names no
   * account: the JMAP session says whose it is. It is never renewed; once
   * the server stops accepting it, the user signs in again.
   */
  loginWithToken: (serverUrl: string, token: string, rememberMe?: boolean, accountId?: string) => Promise<boolean>;
  loginWithOAuth: (serverUrl: string, code: string, codeVerifier: string, redirectUri: string, serverId?: string, iss?: string) => Promise<boolean>;
  loginWithServerSso: (code: string, state: string, iss?: string) => Promise<boolean>;
  /**
   * The desktop app on an instance: the one-time code from its browser sign-in, with the
   * verifier it kept. `blocked` is the device's own list of servers saying no.
   */
  loginWithDesktopHandoff: (code: string, verifier: string, options: { remember: boolean; rememberPassword: boolean; allowedServers: string[] | null; customServersAllowed: boolean }) => Promise<'ok' | 'blocked' | 'failed'>;
  loginWithWebAppHandoff: (state: string, code: string, verifier: string) => Promise<WebAppHandoffOutcome>;
  loginDemo: () => Promise<boolean>;
  /**
   * Obtain a usable access token for `accountId`, or the active account.
   *
   * Renews against the IdP by default. `allowCached` lets a session restore
   * reuse the token the server still holds for this slot - IdPs that gate
   * refresh tokens behind an `nbf` claim reject an early renewal outright.
   */
  refreshAccessToken: (options?: { allowCached?: boolean; accountId?: string }) => Promise<string | null>;
  /**
   * Sign out of the active account. Switches to the next signed-in account
   * when there is one; otherwise ends the identity provider's session too
   * (see {@link LogoutOptions}) and leaves the app.
   */
  logout: (options?: LogoutOptions) => Promise<void>;
  /**
   * Sign out of every account. Ends at most one identity provider session:
   * see {@link pickEndSessionSlot}; none with `endProviderSession: false`
   * (the organisation's session limits, which sign out without asking).
   */
  logoutAll: (options?: LogoutOptions) => Promise<void>;
  removeAccount: (accountId: string, reason?: AccountRemovalReason) => void;
  switchAccount: (accountId: string) => Promise<void>;
  checkAuth: () => Promise<void>;
  /**
   * Start-up of a pop-out window, in place of checkAuth: takes the session
   * from a main window, or from the remembered cookies when none is open.
   * Never evicts an account and starts no token timers.
   */
  startSharedSession: (options?: { accountId?: string }) => Promise<'ready' | 'no-session'>;
  clearError: () => void;
  syncIdentities: () => void;
  /**
   * Keep a Basic-auth session working after the user changed the password:
   * the client, the server-side management context and the remembered
   * session still hold the old one, which the server now refuses.
   */
  updateBasicPassword: (newPassword: string) => Promise<void>;
  /**
   * Keep a Basic-auth session working after the user turned two-step sign-in
   * on: the server refuses the password alone from then on, so the session
   * goes over to tokens, as a sign-in with that password and code would. A
   * session on another password (an app password) still works and stays.
   * Rejects when the server gave none.
   */
  moveBasicSessionToTokens: (password: string, code: string) => Promise<void>;
  /**
   * Sign in, in the background, to a Basic account restored from the account
   * list backup with its password. The active account stays as it is.
   * Resolves false when the server refuses the password or cannot be reached,
   * and `server_too_old` for a Stalwart older than Bulwark supports.
   */
  signInRestoredAccount: (accountId: string, password: string, rememberMe: boolean) => Promise<boolean | 'server_too_old'>;
  /**
   * Reload the active account's sender identities from the server. Quiet on
   * failure unless `throwOnError` is set.
   */
  refreshIdentities: (options?: { throwOnError?: boolean }) => Promise<void>;
  getClientForAccount: (accountId: string) => JMAPClient | undefined;
  getAllConnectedClients: () => Map<string, JMAPClient>;
  /**
   * After a start without the server (offline mode, #523): sign the
   * accounts that run from this device in for real, now that the server
   * answers. True when every one of them got a real client.
   */
  reconnectOfflineClients: () => Promise<boolean>;
}

/** The store's setter, as the modules that make up the store's actions get it. */
export type AuthSet = (partial: Partial<AuthState> | ((state: AuthState) => Partial<AuthState>)) => void;

export type AuthGet = () => AuthState;

export type LogoutReason = 'idle' | 'max' | 'user';

export interface LogoutOptions {
  /**
   * Also end the identity provider's session when the account signed in
   * through it (#905). Default true. False when the session ended on its own
   * (rejected or unrenewable token): the user did not ask to leave the
   * provider, and signing in again should stay a single click.
   */
  endProviderSession?: boolean;
  /**
   * A device wipe ends browser-wide Web Push right after recording its own
   * end-of-wipe marker, so sign-out leaves browser-level push teardown to it.
   */
  deferBrowserPush?: boolean;
  /**
   * The app, not the user, ends this login, and nothing says the login itself
   * is over (an outage, an unknown refusal): local mail and the outbox stay,
   * hidden, for the next sign-in or 30 days.
   */
  keepLocalData?: boolean;
  /** It's the organisation's idle or session limit that ended it: with `keepLocalData`, what lib/offline/device-wipe.ts is told. */
  sessionLimit?: boolean;
  reason?: LogoutReason;
  draftsUnsaved?: boolean;
}
