import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useAccountStore } from '@/stores/account-store';
import { notifyParent } from '@/lib/iframe-bridge';
import { IS_LITE } from '@/lib/lite';
import { isPopoutWindow } from '@/lib/popout/window-role';
import { noteCredentialsRejected, type ForcedSignOutKind } from '@/lib/offline/credentials-rejected';
import { CREDENTIALS_REFUSED_CONFIRM_MS, markLoginRefused } from '@/lib/devices/wipe-state';
import { markEvicted, useOfflineStore } from '@/lib/offline/state';
import { flushComposers } from '@/lib/compose-flush-registry';
import { parkExpiredDraftsUnsaved } from '@/lib/auth/parked-sign-in';
import type { AuthSet, AuthGet } from './types';
import { closingSlots } from './slot-credentials';
import { requireAccountSignIn } from './account-eviction';
import { refusedAtConnect, clients } from './connected-clients';
import { markSessionExpired } from './login-redirect';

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

/**
 * The server kept refusing this login, after a fresh try each time: it signs out
 * at once. It has no parsed refusal like `invalid_grant` to go by, and this is the
 * only word a password login ever gets.
 */
async function endRefusedLogin(accountId: string, get: AuthGet): Promise<void> {
  const account = useAccountStore.getState().getAccountById(accountId);
  if (!account || endingRefused.has(accountId)) return;
  endingRefused.add(accountId);
  try {
    if (get().activeAccountId !== accountId) {
      noteRefusedLogin(accountId, true);
      get().removeAccount(accountId, 'evicted');
      return;
    }
    await saveDraftsBeforeExpiry(account.cookieSlot ?? 0);
    noteRefusedLogin(accountId, true);
    // Another account may have become active while the drafts saved.
    if (get().activeAccountId !== accountId) {
      await requireAccountSignIn(accountId, get().client);
      return;
    }
    notifyParent('sso:session-expired');
    markSessionExpired();
    await get().logout({ endProviderSession: false, keepLocalData: true });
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
  client.onCredentialsRefused?.((refusedForMs) => {
    // A pop-out is on another window's session. Lite keeps no data to wait.
    if (!accountId || IS_LITE || isPopoutWindow()) return;
    // Still connecting: the restore that started this decides, when it fails.
    if (clients.get(accountId) !== client) {
      refusedAtConnect.add(accountId);
      return;
    }
    if (refusedForMs >= CREDENTIALS_REFUSED_CONFIRM_MS) void endRefusedLogin(accountId, get);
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
