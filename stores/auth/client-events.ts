import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { notifyParent } from '@/lib/iframe-bridge';
import { IS_LITE } from '@/lib/lite';
import { isPopoutWindow } from '@/lib/popout/window-role';
import { LOGIN_REFUSED_EVENT, type LoginRefusedDetail } from '@/lib/auth/login-news';
import { noteCredentialsRejected, type ForcedSignOutKind } from '@/lib/offline/credentials-rejected';
import { CREDENTIALS_REFUSED_CONFIRM_MS, markLoginRefused } from '@/lib/devices/wipe-state';
import { markEvicted, useOfflineStore } from '@/lib/offline/state';
import { flushComposers } from '@/lib/compose-flush-registry';
import { parkExpiredDraftsUnsaved, takeSessionExpiry } from '@/lib/auth/parked-sign-in';
import type { AuthSet, AuthGet } from './types';
import { closingSlots } from './slot-credentials';
import { forgetLoginRows, requireAccountSignIn } from './account-eviction';
import { refusedAtConnect, clients } from './connected-clients';
import { markSessionExpired, saveRedirectAfterLogin } from './login-redirect';
import { passwordRefused } from './refused-password';

/** What a client reports about its login (refused, rate limited, offline) and how the store follows. */

/** errorMessage of an account the server refused as a whole (AccountUnavailableError). */
export const ACCOUNT_REFUSED = 'account_refused';

const endingRefused = new Set<string>();

/**
 * This login ended with nobody asking: the server refused it, or the organisation's
 * idle or session limit ran out. The data hides from here on. It waits for the next
 * sign-in, or goes after 30 days, or now if the organisation asks for that
 * (lib/devices/wipe-state.ts, lib/offline/device-wipe.ts). The usual cause is a
 * password changed on another device: nothing goes by itself, unsent mail included.
 * `certain`: not one bad answer at a connect.
 */
export function noteRefusedLogin(accountId: string, certain: boolean, kind: ForcedSignOutKind = 'refused'): void {
  if (useOfflineStore.getState().enabled.includes(accountId)) {
    const { accounts } = useAccountStore.getState();
    const account = accounts.find((entry) => entry.id === accountId);
    markLoginRefused(accountId, {
      certain,
      kind,
      seenBy: accounts.filter((entry) => entry.id !== accountId).map((entry) => entry.id),
      label: account?.email || account?.username,
      username: account?.username,
    });
    markEvicted(accountId);
  }
  noteCredentialsRejected(accountId, certain, kind);
}

function sayLoginRefused(account: AccountEntry, { says, draftsUnsaved = false }: { says: boolean; draftsUnsaved?: boolean }): void {
  // With data kept on this device, the note about that says it (takeSiblingToasts).
  const ended = says && !useOfflineStore.getState().enabled.includes(account.id);
  if ((!ended && !draftsUnsaved) || typeof window === 'undefined') return;
  const detail: LoginRefusedDetail = { account: account.email || account.username, ended, draftsUnsaved };
  window.dispatchEvent(new CustomEvent(LOGIN_REFUSED_EVENT, { detail }));
}

/**
 * The server refused this login's password, or kept refusing the login after a
 * fresh try each time: it signs out at once and waits in the list for a new
 * sign-in. It has no parsed refusal like `invalid_grant` to go by, and this is
 * the only word a password login ever gets. `says`: this tab tells the user;
 * otherwise another one does. `certain`: the refusal lasted, so the data here
 * may go if the organisation asks for that.
 */
export async function endRefusedLogin(accountId: string, set: AuthSet, get: AuthGet, { says = true, certain = true } = {}): Promise<void> {
  const account = useAccountStore.getState().getAccountById(accountId);
  if (!account || endingRefused.has(accountId)) return;
  endingRefused.add(accountId);
  const endInBackground = async (draftsUnsaved = false) => {
    await requireAccountSignIn(accountId, get().client);
    forgetLoginRows(set, accountId, get().client);
    sayLoginRefused(account, { says, draftsUnsaved });
    // Said here, and not again by the sign-in page.
    if (draftsUnsaved) takeSessionExpiry();
  };
  try {
    if (get().activeAccountId !== accountId) {
      noteRefusedLogin(accountId, certain);
      await endInBackground();
      return;
    }
    const draftsUnsaved = await saveDraftsBeforeExpiry(account.cookieSlot ?? 0);
    noteRefusedLogin(accountId, certain);
    // Another account may have become active while the drafts saved.
    if (get().activeAccountId !== accountId) {
      await endInBackground(draftsUnsaved);
      return;
    }
    notifyParent('sso:session-expired');
    // A message lost here is this tab's own to tell.
    if (says || draftsUnsaved) markSessionExpired();
    else saveRedirectAfterLogin();
    await get().logout({ endProviderSession: false, keepLocalData: true });
    // Another account is on screen now. One that has to load the page first says nothing here.
    const { activeAccountId } = get();
    if (activeAccountId && clients.has(activeAccountId)) {
      sayLoginRefused(account, { says, draftsUnsaved });
      takeSessionExpiry();
    }
  } finally {
    endingRefused.delete(accountId);
  }
}

export function bindClientStatusHandlers(
  client: IJMAPClient,
  set: AuthSet,
  get: AuthGet,
  accountId?: string,
): void {
  client.onCredentialsRefused?.((refusedForMs, refusedHeader, inDoubt) => {
    if (!accountId) return;
    const held = clients.get(accountId);
    if (held === client && refusedHeader !== undefined) {
      void passwordRefused(set, get, accountId, held, refusedHeader, inDoubt);
      return;
    }
    // A pop-out is on another window's session. Lite keeps no data to wait.
    if (IS_LITE || isPopoutWindow()) return;
    // Still connecting: the restore that started this decides, when it fails.
    if (held !== client) {
      refusedAtConnect.add(accountId);
      return;
    }
    if (refusedForMs >= CREDENTIALS_REFUSED_CONFIRM_MS) void endRefusedLogin(accountId, set, get);
  });

  // Refused as a whole, e.g. deleted on the server (#1539): the client has stopped,
  // and the account list shows it in trouble. Switching to it asks for a sign-in.
  client.onAccessRefused?.(() => {
    if (!accountId) return;
    useAccountStore.getState().updateAccount(accountId, { isConnected: false, hasError: true, errorMessage: ACCOUNT_REFUSED });
  });

  client.onConnectionChange((connected) => {
    if (!accountId || get().activeAccountId === accountId) {
      set({ connectionLost: !connected });
    }
    if (accountId) {
      useAccountStore.getState().updateAccount(accountId, { isConnected: connected });
    }
  });

  client.onRateLimit((rateLimited, retryAfterMs) => {
    const isActiveAccount = !accountId || get().activeAccountId === accountId;
    const nextRateLimitUntil = rateLimited ? Date.now() + retryAfterMs : null;

    if (isActiveAccount) {
      set({
        isRateLimited: rateLimited,
        rateLimitUntil: nextRateLimitUntil,
        connectionLost: false,
      });
    }

    if (accountId) {
      useAccountStore.getState().updateAccount(accountId, {
        isConnected: !rateLimited,
        hasError: rateLimited,
        errorMessage: rateLimited ? 'Temporarily rate limited by server' : undefined,
      });
    }
  });
}

/** How long an expired session waits for the open composers to save. */
export const EXPIRY_DRAFT_FLUSH_MS = 3000;

/**
 * The server refused to renew the session. The access token in hand usually
 * still works for a while (renewal runs before it expires), so the open
 * composers save their drafts with it before the sign-out throws their
 * state away, as the organisation's idle timeout does (WCAG 2.2.5). The
 * slot counts as closing meanwhile: a save that needs a new token gets none
 * at once instead of waiting on this refresh. Bounded, so a hung save never
 * keeps an expired session open.
 */
export async function saveDraftsBeforeExpiry(slot: number): Promise<boolean> {
  closingSlots.add(slot);
  try {
    const result = await flushComposers(EXPIRY_DRAFT_FLUSH_MS);
    if (result.failed > 0 || result.timedOut) {
      parkExpiredDraftsUnsaved();
      return true;
    }
  } catch {
    /* the sign-out goes on */
  }
  return false;
}
