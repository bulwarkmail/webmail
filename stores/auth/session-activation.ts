import { whenIdle } from '@/lib/when-idle';
import { matchSurface } from '@/lib/deep-links';
import { JMAPClient } from '@/lib/jmap/client';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { restoreCalendarViewSetAside } from '@/stores/calendar/persisted-cleanup';
import { currentStoreEpoch } from '@/lib/store-epoch';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { debug } from '@/lib/debug';
import { getMaxAccounts } from '@/lib/account-utils';
import { notifyParent } from '@/lib/iframe-bridge';
import { getRegisteredAccountStore, snapshotAccount, clearAllStores } from '@/lib/account-state-manager';
import type { Identity } from '@/lib/jmap/types';
import { authHooks } from '@/lib/plugin-hooks';
import { checkStoreOwner } from '@/lib/offline/state';
import { toAsciiEmail } from '@/lib/idn';
import { generateUUID } from '@/lib/uuid';
import { readSignInTarget } from '@/lib/auth/parked-sign-in';
import type { AuthState, AuthSet, AuthGet } from './types';
import { freshLoginDone } from '@/lib/app-lock/sign-out';
import { clearSlotCredentials, waitForCredentialCleanup, syncStalwartAuthContext, signedInAtForSlot } from './slot-credentials';
import { clients, holdClient } from './connected-clients';
import { requireAccountSignIn } from './account-eviction';
import { bindClientStatusHandlers } from './client-events';
import { syncAccountDisplayName, type OrderedIdentities, orderIdentities, storeIdentities, resumeSettingsSync, identityFields } from './identities';
import { clearRefreshTimer, scheduleRefresh } from './refresh-schedule';
import { accountIdForSignIn, buildServerIdentifiers, renamedTo, sessionMarks, targetUsername, lastSignInSlot, noteSlotSignIn, providerUsername, signInTarget, slotHolder, storedSlotOwner, verifySignInTarget } from './session-ownership';

/** The rest of every sign-in once its client is connected. */

export function getClientRateLimitState(client: IJMAPClient | null): Pick<AuthState, 'isRateLimited' | 'rateLimitUntil'> {
  if (!client) {
    return { isRateLimited: false, rateLimitUntil: null };
  }

  const remainingMs = client.getRateLimitRemainingMs();
  if (remainingMs <= 0) {
    return { isRateLimited: false, rateLimitUntil: null };
  }

  return {
    isRateLimited: true,
    rateLimitUntil: Date.now() + remainingMs,
  };
}

/** The auth state that shows `account` as the one in use, through `client`. */
export function signedInState(
  account: Pick<AccountEntry, 'id' | 'serverUrl' | 'username' | 'authMode' | 'rememberMe'>,
  client: IJMAPClient,
): Partial<AuthState> {
  return {
    isAuthenticated: true,
    isLoading: false,
    serverUrl: account.serverUrl,
    username: account.username,
    client,
    ...getClientRateLimitState(client),
    authMode: account.authMode,
    rememberMe: account.rememberMe,
    connectionLost: false,
    error: null,
    activeAccountId: account.id,
  };
}

/**
 * The stores' first loads after a sign-in. The page on screen waits for its
 * own; the others go as background work, after what someone waits for: a
 * click in the first seconds isn't queued behind the address book.
 */
export function initializeFeatureStores(client: IJMAPClient): void {
  const surface = typeof window === 'undefined' ? null : matchSurface(window.location.pathname)?.surface ?? null;
  const isBackgroundFor = (...surfaces: string[]) => !surfaces.includes(surface ?? '');
  const epoch = currentStoreEpoch();

  const tasks: Array<{
    key: string;
    needed: boolean;
    background: boolean;
    load: () => Promise<unknown>;
  }> = [
    {
      key: 'contact',
      needed: client.supportsContacts() || client.supportsPrincipals(),
      background: isBackgroundFor('contacts'),
      load: () => import('@/stores/contact-store'),
    },
    {
      key: 'vacation',
      needed: client.supportsVacationResponse(),
      background: isBackgroundFor('settings'),
      load: () => import('@/stores/vacation-store'),
    },
    {
      key: 'calendar',
      needed: client.supportsCalendars(),
      background: isBackgroundFor('calendar', 'tasks'),
      load: () => import('@/stores/calendar-store'),
    },
    {
      key: 'filter',
      needed: client.supportsSieve(),
      background: true,
      load: () => import('@/stores/filter-store'),
    },
  ];

  const deferred: typeof tasks = [];
  for (const task of tasks) {
    const registered = getRegisteredAccountStore(task.key);
    if (registered?.initFeature) {
      registered.initFeature(client, task.background);
      continue;
    }
    if (task.needed) {
      deferred.push(task);
    }
  }

  if (deferred.length === 0) return;

  const runDeferred = () => {
    if (currentStoreEpoch() !== epoch) return;
    for (const task of deferred) {
      void task.load().then(() => {
        if (currentStoreEpoch() !== epoch) return;
        getRegisteredAccountStore(task.key)?.initFeature?.(client, task.background);
      }).catch((err) => debug.error(`Failed to initialize ${task.key} store:`, err));
    }
  };

  // On mail boot, defer dynamic imports of non-mail stores until after initial
  // paint/idle so mail list chunks and rendering never contend with calendar,
  // contacts, vacation or filter code.
  if (typeof window !== 'undefined' && (surface === null || surface === 'mail')) {
    whenIdle(runDeferred, { timeout: 1000, otherwise: 150 });
  } else {
    runDeferred();
  }
}

export function notifySignedIn(state: { activeAccountId: string | null; username: string | null }): void {
  if (!state.activeAccountId) return;
  restoreCalendarViewSetAside(state.activeAccountId);
  // The organisation's maximum session length counts from a sign-in, never
  // from a restore, and from the server's time when it said.
  const slot = useAccountStore.getState().getAccountById(state.activeAccountId)?.cookieSlot;
  useAccountStore.getState().updateAccount(state.activeAccountId, { signedInAt: signedInAtForSlot(slot) });
  void authHooks.onLogin.emit({ accountId: state.activeAccountId, username: state.username ?? '' });
}

/**
 * A provider's tokens are in, with the refresh token already in the slot's cookie: the
 * rest of a sign-in. Server-side SSO, and the desktop app's sign-in on an instance.
 */
export async function adoptProviderSession(
  set: AuthSet,
  get: AuthGet,
  session: {
    serverUrl: string;
    accessToken: string;
    expiresIn: number;
    remember: boolean | undefined;
    slot: number;
    /**
     * Tokens from a typed password, not a provider's page: the account the user knows, under
     * the name they typed. It has the same id as any other password sign-in with that name, so
     * what its last sign-out kept comes back, and its password settings stay (#1432).
     */
    typedUsername?: string;
  },
): Promise<void> {
  const { serverUrl, accessToken, expiresIn, remember, slot } = session;
  const emailStore = startEmailStoreLoad();
  const typed = session.typedUsername ? toAsciiEmail(session.typedUsername) : '';
  // Unknown until the session names it. A renewal without it would be the active account's.
  let boundAccountId: string | undefined;
  const target = signInTarget(serverUrl, readSignInTarget());
  await waitForCredentialCleanup(slot);
  const client = JMAPClient.withBearer(serverUrl, accessToken, typed, async () => (boundAccountId ? get().refreshAccessToken({ accountId: boundAccountId }) : null), expiresIn);
  await client.connect();

  const jmapUsername = client.getUsername();
  await verifySignInTarget(get, client, target);
  const identities = orderIdentities(await client.getIdentities(), typed || jmapUsername);
  // For SSO/OIDC, the JMAP session account name may be the
  // preferred_username claim rather than the real email address.
  // Prefer the email from the primary identity when available.
  const name = typed || providerUsername(client, identities.primaryIdentity?.email, serverUrl);
  const username = target ? await targetUsername(client, target, name) : name;
  const accountId = target?.id ?? await accountIdForSignIn(client, username, serverUrl, slot);
  boundAccountId = accountId;

  await activateSession(set, get, {
    client,
    serverUrl,
    username,
    accountId,
    // The refresh-token cookie was written to `slot` by the route that redeemed the code.
    cookieSlot: slot,
    authMode: 'oauth',
    rememberMe: remember !== false,
    providerSession: !typed,
    target,
    identities,
    token: { accessToken, expiresIn },
    emailStore,
  });
  notifyParent('sso:auth-success', { username });
}

type EmailStoreModule = typeof import('@/stores/email-store');

interface EmailStoreLoad {
  loaded: () => EmailStoreModule | null;
  load: Promise<EmailStoreModule>;
}

/**
 * The email store, loaded from the start of a sign-in so it is at hand by the
 * time the first mail requests go out. It comes by dynamic import: a static
 * one would close an import cycle.
 */
export function startEmailStoreLoad(): EmailStoreLoad {
  let module: EmailStoreModule | null = null;
  const load = import('@/stores/email-store').then((m) => (module = m));
  load.catch(() => {});
  return { loaded: () => module, load };
}

interface SessionActivation {
  /** Connected, and checked against the sign-in target. */
  client: JMAPClient;
  serverUrl: string;
  username: string;
  accountId: string;
  /** The slot the sign-in's cookies were written to: the entry follows it. */
  cookieSlot: number;
  authMode: AuthState['authMode'];
  rememberMe: boolean;
  /**
   * Signed in on the identity provider's own page, so signing out can end that
   * session too (#905). The other sign-ins record what the server says the
   * account is called instead, for the account switch's check.
   */
  providerSession: boolean;
  /** The account a "sign in again" asked for. */
  target: AccountEntry | undefined;
  /** Already ordered when the account's name came from them, still on the way otherwise. */
  identities: OrderedIdentities | Promise<Identity[]>;
  /** The access token of a sign-in that renews it. */
  token: { accessToken: string; expiresIn: number } | null;
  emailStore: EmailStoreLoad;
  /** The write that keeps a password or pasted token for the next visit (persistSession), when there is one. */
  sessionWrite?: Promise<boolean> | null;
}

/** A sign-in through a page names its account only now. Turned away at the end, it would have changed what is kept here. */
function refuseAccountPastLimit(accountId: string): void {
  const { accounts, getAccountById } = useAccountStore.getState();
  const max = getMaxAccounts();
  if (accounts.length >= max && !getAccountById(accountId)) throw new Error(`Maximum of ${max} accounts reached`);
}

/**
 * The rest of every sign-in once its client is connected: set the previous
 * account aside, register the new one, make it active and start its loads.
 * Between the last check of the sign-in target and the state update nothing
 * waits, so an account removed meanwhile can't come back.
 */
export async function activateSession(
  set: AuthSet,
  get: AuthGet,
  session: SessionActivation,
): Promise<void> {
  const { client, serverUrl, username, accountId, cookieSlot, authMode, rememberMe, providerSession, target, token, sessionWrite } = session;
  const accountStore = useAccountStore.getState();

  // Before anything changes here: refused, the account on screen stays as it is.
  try {
    refuseAccountPastLimit(accountId);
    await checkStoreOwner(accountId, client, serverUrl);
  } catch (error) {
    client.disconnect();
    // What the sign-in wrote to its slot goes too, unless an account runs on it.
    const holder = accountStore.accounts.find((account) => account.cookieSlot === cookieSlot);
    if (!holder || holder.awaitingSignIn) await clearSlotCredentials(cookieSlot);
    // The account itself does, on what was there before: a start would take what is there now for that.
    else if (holder.id === accountId) {
      await requireAccountSignIn(accountId, get().client);
      if (get().activeAccountId === accountId) set({ client: null, isAuthenticated: false });
    }
    throw error;
  }

  // The account may have run on renewed tokens until now. The server drops
  // its refresh token with this sign-in, so a renewal would only be refused.
  if (!token) clearRefreshTimer(accountId);

  // Before anything is loaded for the new account, or it would be snapshotted
  // as the previous account's.
  const prevAccountId = get().activeAccountId;
  if (prevAccountId && prevAccountId !== accountId) {
    snapshotAccount(prevAccountId);
    clearAllStores();
  }

  // The server-side helpers the mail view calls next need the context, so it
  // is waited for. It never throws.
  const [identities, contextStored] = await Promise.all([
    session.identities instanceof Promise
      ? session.identities.then((raw) => orderIdentities(raw, username, accountId))
      : orderIdentities(session.identities.identities, username, accountId),
    // The routes that issue tokens cleared the slot themselves, but for the
    // remembered session of an earlier sign-in.
    syncStalwartAuthContext(serverUrl, username, client.getAuthHeader(), cookieSlot, authMode === 'oauth'
      ? { tokenSignIn: true }
      : { newSignIn: true, sessionKept: !!sessionWrite }),
  ]);

  await verifySignInTarget(get, client, target, { ownSlot: cookieSlot !== target?.cookieSlot });
  // Only once the sign-in may go ahead: the identity store never holds this
  // account's identities while another account is named active.
  const { primaryIdentity } = storeIdentities(identities);
  const replacedClient = clients.get(accountId);
  holdClient(accountId, client);
  bindClientStatusHandlers(client, set, get, accountId);

  // Mailboxes, quota and the folder's first page first: the first rows wait
  // for them, and nothing else here does. Asked for before the other stores'
  // first requests and before the sign-in flips the app to signed in (below,
  // in this same task, so the auth and account stores never disagree).
  const prefetch = (m: EmailStoreModule, options?: { becomesActive: boolean }) => m.useEmailStore.getState().prefetchInitialData(client, options).catch((err) => {
    debug.error('Initial data prefetch failed:', err);
  });
  const emailStore = session.emailStore.loaded();
  if (emailStore) void prefetch(emailStore, { becomesActive: true });
  else session.emailStore.load.then((m) => prefetch(m)).catch(() => {});
  // After the clear above, which would otherwise reset the new account's
  // feature flags and drop the loads just started (#1618).
  initializeFeatureStores(client);

  // The slot the account has had until now. Another tab may have given it to
  // another account, which only the stored list knows, until it is written below.
  const earlierSlot = lastSignInSlot(accountId) ?? accountStore.getAccountById(accountId)?.cookieSlot;
  const earlierSlotTaken = earlierSlot !== undefined && storedSlotOwner(earlierSlot, accountId) === 'other';

  // Renamed on the server: everything kept here goes by the entry's id, which stays.
  const entry = accountStore.getAccountById(accountId);
  if (entry && entry.username !== username) {
    accountStore.updateAccount(accountId, { ...renamedTo(entry, username), ...(primaryIdentity?.email ? { email: primaryIdentity.email } : {}) });
  }
  // addAccount updates an existing entry's sign-in fields and keeps its slot.
  // It refuses a new one past the account limit: the client held for it goes.
  try {
    accountStore.addAccount({
      id: accountId,
      label: primaryIdentity?.name || username,
      serverUrl,
      username,
      authMode,
      rememberMe,
      displayName: primaryIdentity?.name || username,
      email: primaryIdentity?.email || username,
      lastLoginAt: Date.now(),
      isConnected: true,
      hasError: false,
      isDefault: accountStore.accounts.length === 0,
    });
  } catch (error) {
    if (clients.get(accountId) === client) clients.delete(accountId);
    client.disconnect();
    // What the sign-in wrote to its slot goes too, unless an account owns it.
    if (!slotHolder(cookieSlot)) void clearSlotCredentials(cookieSlot);
    throw error;
  }
  // The cookies' slot is the source of truth: a new entry's slot may disagree
  // if another tab claimed one mid-flow. Capture the server-confirmed identity
  // so a later account switch recognizes this session even when `username` is
  // a short login name the server canonicalizes to a different address.
  const serverIdentifiers = providerSession ? [] : buildServerIdentifiers(client.getSessionUsername(), primaryIdentity?.email, serverUrl);
  accountStore.updateAccount(accountId, {
    cookieSlot,
    providerSession,
    signInId: generateUUID(),
    ...(serverIdentifiers.length > 0 ? { serverIdentifiers } : {}),
    ...sessionMarks(client),
  });
  // What the account left in its earlier slot is no one's now: signing out
  // wouldn't clear it, and the next person here could open it.
  if (earlierSlot !== undefined && earlierSlot !== cookieSlot && !earlierSlotTaken && !slotHolder(earlierSlot)) {
    void clearSlotCredentials(earlierSlot, { accountMoved: true });
  }
  accountStore.setActiveAccount(accountId);
  void syncAccountDisplayName(accountId, client, primaryIdentity?.name);

  set({
    ...signedInState({ id: accountId, serverUrl, username, authMode, rememberMe }, client),
    ...identityFields(),
    accessToken: token?.accessToken ?? null,
    tokenExpiresAt: token ? Date.now() + token.expiresIn * 1000 : null,
  });

  // The context above left the slot's remembered session to that write. It
  // failed: what is there is an earlier account's, for a reload to open.
  const earlierGone = sessionWrite?.then((kept) => {
    if (kept || clients.get(accountId) !== client) return kept;
    return syncStalwartAuthContext(serverUrl, username, client.getAuthHeader(), cookieSlot, { newSignIn: true });
  }) ?? contextStored;
  if (replacedClient !== client) replacedClient?.disconnect();

  if (token) {
    scheduleRefresh(token.expiresIn, () => get().refreshAccessToken({ accountId }), accountId);
  }
  void resumeSettingsSync(set, { id: accountId, username, serverUrl });
  if (providerSession) freshLoginDone();
  notifySignedIn(get());
  noteSlotSignIn(accountId, { kept: sessionWrite, earlierGone });
}
