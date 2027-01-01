import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { mainWindowStorage } from '@/lib/popout/window-role';
import { IS_DESKTOP_BUILD } from '@/lib/desktop/flag';
import { forgetDesktopServer } from '@/lib/desktop/bridge';
import { accountIdFor, accountNamed, getMaxAccounts, MAX_ACCOUNT_SLOTS, pickAccountColor, reassignClashingAccountColors } from '@/lib/account-utils';
import { authHooks } from '@/lib/plugin-hooks';
import { clearEvicted, dropEvictedOwner, isEvicted, mailServerKey, markEvicted, rememberEvictedOwner } from '@/lib/offline/state';
import { readParkedSlots } from '@/lib/impersonation/parked-slots';
import { setSlotAccounts } from '@/lib/auth/slot-account';
import { slotSignIns } from '@/lib/auth/slot-sign-ins';
import { createListeners } from '@/lib/listeners';
import { waitUntil } from '@/lib/wait-until';
import { accountListStorage } from './auth/account-list-storage';

/** A new account can't have this name: the id made from it is still that of an account renamed since. */
export const NAME_IN_USE = 'NAME_IN_USE';

export type AccountRemovalReason = 'explicit' | 'evicted' | 'wiped';

const removalListeners = createListeners<[accountId: string, reason: AccountRemovalReason]>();

/** Told when an account's session is evicted or its entry leaves the registry. */
export const onAccountRemoved = removalListeners.subscribe;

function sameServerOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return a === b;
  }
}

export interface AccountEntry {
  /**
   * Unique key: `${username}@${serverHostname}` of the first sign-in. An
   * account renamed on the server keeps it: look one up by name with
   * accountIdFor (lib/account-utils.ts).
   */
  id: string;
  /** Display label (defaults to email, user-editable) */
  label: string;
  /** Full server URL */
  serverUrl: string;
  /** Username / email used to authenticate */
  username: string;
  /**
   * Authentication mode: a password (Basic), OAuth/SSO tokens that renew, or
   * an access token the user pasted (Bearer, no renewal).
   */
  authMode: 'basic' | 'oauth' | 'token';
  /** Cookie slot index for session/token cookies (0 ≤ slot < MAX_ACCOUNT_SLOTS) */
  cookieSlot: number;
  /** Whether "Remember Me" was checked (password and access-token logins) */
  rememberMe: boolean;
  /**
   * Signed in through the identity provider's own login (OAuth code or SSO
   * flow), so the provider may hold a login session that signing out should
   * end too (#905). A password login, even one upgraded to OAuth tokens, has
   * none. `undefined` = signed in before this was recorded.
   */
  providerSession?: boolean;
  /**
   * Server-confirmed account identifiers captured at login: the account-id form
   * ({@link generateAccountId}) of the JMAP Session.username and the primary
   * sending-identity email. The account-switch guard matches a reconnected
   * session against these so a short login username (e.g. `linus`) that the
   * server canonicalizes to a full address (`linus@example.com`) is still
   * recognized as the same account. `undefined` = never captured (legacy entry).
   */
  serverIdentifiers?: string[];
  /**
   * Who `serverUrl` says owns the account's mailbox: a JMAP principal id, which
   * unlike the names stays when the account is renamed there. `undefined` =
   * never recorded, or the server names no owner.
   */
  mailboxOwner?: string;
  /**
   * The key `serverUrl` signs its web push with. `mailboxOwner` is an id of the
   * server with this key. `undefined` = never recorded, or it has none.
   */
  serverPushKey?: string;
  /**
   * What `serverUrl` called the session the account last ran on: a login name,
   * unlike `serverIdentifiers`, which hold an address others can have as well.
   * `undefined` = never recorded, or the server names none.
   */
  sessionName?: string;
  /** Cached display info */
  displayName: string;
  email: string;
  avatarColor: string;
  /** Timestamp of last successful login */
  lastLoginAt: number;
  /**
   * When the user last signed in to it with a password, token or provider
   * login (not a restore). The organisation's maximum session length counts
   * from here. `undefined` = signed in before this was recorded.
   */
  signedInAt?: number;
  /**
   * The sign-in whose credentials this page runs on: a random id, renewed with
   * each one. It tells a sign-in another tab made since from this page's
   * (stores/auth/session-ownership.ts). `undefined` = signed in before this
   * was recorded.
   */
  signInId?: string;
  /** Whether this account is currently connected */
  isConnected: boolean;
  /** Whether this account had a connection error */
  hasError: boolean;
  errorMessage?: string;
  /** Whether this is the default account (loaded on app start) */
  isDefault: boolean;
  /**
   * Brought back from the account list backup and not signed in on this
   * device yet. Kept across reloads, and opening it leads to the sign-in form.
   */
  awaitingSignIn?: boolean;
  /**
   * Opened by an admin through an impersonation handoff rather than by the
   * mailbox owner. The server says so each time the session is restored.
   */
  impersonated?: boolean;
}

interface AccountState {
  accounts: AccountEntry[];
  activeAccountId: string | null;
  defaultAccountId: string | null;

  /** `id`: the entry to update or make, when it isn't the one that signs in under this name. */
  addAccount: (entry: Omit<AccountEntry, 'id' | 'cookieSlot' | 'avatarColor'> & { id?: string }) => string;
  /**
   * `reason`: 'explicit' when someone signed the account out or removed it, its
   * offline data goes with it; 'evicted' when the app dropped it by itself.
   */
  removeAccount: (accountId: string, reason?: AccountRemovalReason) => void;
  /** End a remembered session without forgetting its sign-in target. */
  requireSignIn: (accountId: string) => void;
  setActiveAccount: (accountId: string) => void;
  setDefaultAccount: (accountId: string) => void;
  getDefaultAccount: () => AccountEntry | null;
  updateAccount: (accountId: string, updates: Partial<AccountEntry>) => void;
  reorderAccounts: (orderedIds: string[]) => void;
  getActiveAccount: () => AccountEntry | null;
  getAccountById: (accountId: string) => AccountEntry | undefined;
  getNextCookieSlot: () => number;
  hasAccount: (username: string, serverUrl: string) => boolean;
}

export const useAccountStore = create<AccountState>()(
  persist(
    (set, get) => ({
      accounts: [],
      activeAccountId: null,
      defaultAccountId: null,

      addAccount: (entry) => {
        const state = get();

        const id = entry.id ?? accountIdFor(state.accounts, entry.username, entry.serverUrl);
        const existing = state.getAccountById(id);
        if (existing && existing.username !== entry.username) throw new Error(NAME_IN_USE);
        clearEvicted(id);
        dropEvictedOwner(id);
        if (existing) {
          // Already exists - update mutable fields and return existing id.
          // The id leaves out the port and path, so it can be a second server
          // on the same host: the entry names the server signed in to now
          // (the sign-in wiped what the device kept for the other one,
          // lib/offline/state.ts checkStoreOwner).
          set((s) => ({
            accounts: s.accounts.map((a) =>
              a.id === id
                ? {
                    ...a,
                    ...(mailServerKey(a.serverUrl) !== mailServerKey(entry.serverUrl) ? { serverUrl: entry.serverUrl } : {}),
                    rememberMe: entry.rememberMe,
                    isConnected: entry.isConnected,
                    hasError: entry.hasError,
                    errorMessage: undefined,
                    lastLoginAt: entry.lastLoginAt,
                    authMode: entry.authMode,
                    // Any sign-in ends the wait, whichever way it went.
                    awaitingSignIn: entry.awaitingSignIn,
                  }
                : a
            ),
          }));
          return id;
        }

        const max = getMaxAccounts();
        if (state.accounts.length >= max) {
          throw new Error(`Maximum of ${max} accounts reached`);
        }

        const cookieSlot = state.getNextCookieSlot();
        // A hue none of the other accounts has, so the dots in the unified
        // mailbox tell them apart (#1968).
        const avatarColor = pickAccountColor(state.accounts.map((a) => a.avatarColor));
        const isDefault = state.accounts.length === 0; // first account is default

        const account: AccountEntry = {
          ...entry,
          id,
          cookieSlot,
          avatarColor,
          isDefault,
        };

        set((s) => ({
          accounts: [...s.accounts, account],
          // If there is no active account, activate this one
          activeAccountId: s.activeAccountId ?? id,
          defaultAccountId: isDefault ? id : s.defaultAccountId,
        }));
        void authHooks.onAccountAdd.emit({ accountId: id });

        return id;
      },

      requireSignIn: (accountId) => {
        const account = get().getAccountById(accountId);
        if (!account) return;
        // An admin's impersonation ran on an app password that has ended:
        // nobody here can sign in to it again.
        if ((!account.rememberMe && !account.awaitingSignIn) || account.impersonated) {
          get().removeAccount(accountId, 'evicted');
          return;
        }
        if (!isEvicted(accountId)) markEvicted(accountId);
        if (IS_DESKTOP_BUILD && isEvicted(accountId)) rememberEvictedOwner(accountId, account);
        removalListeners.notify(accountId, 'evicted');
        get().updateAccount(accountId, {
          awaitingSignIn: true, isConnected: false, hasError: false, errorMessage: undefined,
          providerSession: false,
        });
        if (get().activeAccountId === accountId) set({ activeAccountId: null });
      },

      removeAccount: (accountId, reason = 'explicit') => {
        if (!get().accounts.some((a) => a.id === accountId)) return;
        const leaving = get().accounts.find((a) => a.id === accountId);
        if (reason === 'evicted') {
          markEvicted(accountId);
          if (IS_DESKTOP_BUILD && leaving && isEvicted(accountId)) rememberEvictedOwner(accountId, leaving);
        }
        removalListeners.notify(accountId, reason);
        set((s) => {
          const remaining = s.accounts.filter((a) => a.id !== accountId);
          const wasDefault = s.defaultAccountId === accountId;
          const wasActive = s.activeAccountId === accountId;

          let newDefault = s.defaultAccountId;
          if (wasDefault) {
            newDefault = remaining[0]?.id ?? null;
            // Mark new default
            if (newDefault) {
              const idx = remaining.findIndex((a) => a.id === newDefault);
              if (idx >= 0) {
                remaining[idx] = { ...remaining[idx], isDefault: true };
              }
            }
          }

          return {
            accounts: remaining,
            activeAccountId: wasActive ? (remaining[0]?.id ?? null) : s.activeAccountId,
            defaultAccountId: newDefault,
          };
        });
        void authHooks.onAccountRemove.emit({ accountId });
        // The desktop app stops trusting a server its last account left.
        if (IS_DESKTOP_BUILD && leaving && !get().accounts.some((a) => sameServerOrigin(a.serverUrl, leaving.serverUrl))) {
          forgetDesktopServer(leaving.serverUrl, 'signed-out');
        }
      },

      setActiveAccount: (accountId) => {
        const account = get().accounts.find((a) => a.id === accountId);
        if (!account) return;
        set({ activeAccountId: accountId });
      },

      setDefaultAccount: (accountId) => {
        const account = get().accounts.find((a) => a.id === accountId);
        if (!account) return;
        set((s) => ({
          defaultAccountId: accountId,
          accounts: s.accounts.map((a) => ({
            ...a,
            isDefault: a.id === accountId,
          })),
        }));
      },

      getDefaultAccount: () => {
        const state = get();
        if (state.defaultAccountId) {
          const account = state.accounts.find((a) => a.id === state.defaultAccountId);
          if (account) return account;
        }
        return state.accounts[0] ?? null;
      },

      updateAccount: (accountId, updates) => {
        // Nothing new: keep the list as it is. Everything keyed on it (the Pro
        // interface's calendars) reloaded on each 30s connection check (#2004).
        const current = get().accounts.find((a) => a.id === accountId);
        if (!current || (Object.keys(updates) as (keyof AccountEntry)[]).every((key) => Object.is(current[key], updates[key]))) return;
        set((s) => ({
          accounts: s.accounts.map((a) =>
            a.id === accountId ? { ...a, ...updates } : a
          ),
        }));
      },

      reorderAccounts: (orderedIds) => {
        set((s) => {
          const byId = new Map(s.accounts.map((a) => [a.id, a]));
          const reordered: AccountEntry[] = [];
          for (const id of orderedIds) {
            const a = byId.get(id);
            if (a) {
              reordered.push(a);
              byId.delete(id);
            }
          }
          // Append any accounts that weren't in the ordered list (defensive)
          for (const a of byId.values()) reordered.push(a);
          return { accounts: reordered };
        });
      },

      getActiveAccount: () => {
        const state = get();
        return state.accounts.find((a) => a.id === state.activeAccountId) ?? null;
      },

      getAccountById: (accountId) => {
        return get().accounts.find((a) => a.id === accountId);
      },

      getNextCookieSlot: () => {
        const { accounts } = get();
        const used = new Set(accounts.map((a) => a.cookieSlot));
        // The admin's own accounts come back after a support session.
        if (accounts.some((a) => a.impersonated)) for (const slot of readParkedSlots()) used.add(slot);
        const nextFree = (taken: Set<number>) => {
          let i = 0;
          while (taken.has(i)) i++;
          return i;
        };
        // Nor a slot an account from another tab signed in to, as long as there are others.
        const next = nextFree(new Set([...used, ...slotSignIns().map((entry) => entry.cookieSlot)]));
        return next < MAX_ACCOUNT_SLOTS ? next : nextFree(used);
      },

      hasAccount: (username, serverUrl) => !!accountNamed(get().accounts, username, serverUrl),
    }),
    {
      name: 'account-registry',
      storage: createJSONStorage(() => accountListStorage(mainWindowStorage())),
      partialize: (state) => ({
        accounts: state.accounts,
        activeAccountId: state.activeAccountId,
        defaultAccountId: state.defaultAccountId,
      }),
      // 1: accounts were coloured by a hash of the address, so two could land
      // on the same or a nearby hue, and some got red. Those get a new
      // colour once (#1968).
      version: 1,
      migrate: (persisted, version) => {
        const state = persisted as { accounts?: AccountEntry[] } | null;
        if (version < 1 && state && Array.isArray(state.accounts)) {
          return { ...state, accounts: reassignClashingAccountColors(state.accounts) };
        }
        return state;
      },
      // `isConnected` / `hasError` describe a *live* JMAP client, which never
      // survives a reload - yet the whole entry is persisted, so a fresh tab
      // rehydrated them as still-connected. Consumers then treated an account
      // whose client had not been restored yet as ready: the unified mailbox
      // filters on `isConnected` and silently dropped such accounts when their
      // client was missing from the map, and the effects keyed on the
      // "connected accounts" signature never re-fired because the signature was
      // already complete at mount. Clearing them here makes both reflect this
      // session, so the signature genuinely changes as each account connects
      // (#950).
      onRehydrateStorage: () => (state) => {
        if (!state) return;
        state.accounts = state.accounts.map((a) => (
          a.isConnected || a.hasError
            ? { ...a, isConnected: false, hasError: false, errorMessage: undefined }
            : a
        ));
      },
    }
  )
);

setSlotAccounts((slot) => useAccountStore.getState().accounts.find((account) => account.cookieSlot === slot && !account.awaitingSignIn));

/**
 * Resolves once the login `accountId` is connected, or with `false` when it
 * never will be: not one of this browser's logins, its restore failed, or
 * `timeoutMs` went by.
 *
 * A link can arrive while the browser is still reconnecting its logins - a
 * notification tapped with the app closed does exactly that - and they come
 * back one at a time, so the mailbox a link names is often not connected yet
 * when the link is read. Treating "not yet" as "unavailable" sent the user to
 * the wrong mailbox with an error; this waits for the login instead.
 */
export async function waitForConnectedAccount(accountId: string, timeoutMs = 20_000): Promise<boolean> {
  const login = () => useAccountStore.getState().accounts.find((a) => a.id === accountId);
  const settled = () => {
    const account = login();
    return !account || account.isConnected || account.hasError;
  };
  await waitUntil(useAccountStore.subscribe, settled, timeoutMs);
  return login()?.isConnected === true;
}
