"use client";

import { useEffect, useRef } from "react";
import { usePushAccount } from "@/hooks/use-push-account";
import { useAccountStore } from "@/stores/account-store";
import { useAuthStore } from "@/stores/auth-store";
import { notificationFiltersChanged, pushFilterFor, startKeepingNotificationFilters, useNotificationFiltersKey } from "@/stores/login-notification-filters";
import { resyncWebPush } from "@/lib/web-push";

export const FILTER_RESYNC_DELAY_MS = 1_000;

interface ResyncTarget {
  client: NonNullable<ReturnType<typeof useAuthStore.getState>["client"]>;
  accountLabel?: string;
  /** The login it belongs to (AccountEntry.id). */
  loginId: string | null;
}

/**
 * Every login whose push registration this tab should keep alive: the active
 * one first, then each other connected login. Push can be enabled for a login
 * that is not on screen (the all-accounts panel in settings), and Stalwart
 * expires a PushSubscription after 7 days, so renewing only the active login
 * would let the others lapse. The other clients are the ones the auth store
 * already keeps for the account switcher, so this opens no new connection;
 * resyncWebPush itself skips logins without push in a local check.
 */
function resyncTargets(
  activeClient: ResyncTarget["client"],
  activeLabel: string | undefined,
): ResyncTarget[] {
  const auth = useAuthStore.getState();
  const targets: ResyncTarget[] = [{ client: activeClient, accountLabel: activeLabel, loginId: auth.activeAccountId ?? null }];
  const others = auth.getAllConnectedClients?.() ?? new Map();
  if (others.size === 0) return targets;
  const accounts = useAccountStore.getState().accounts;
  for (const [loginId, other] of others) {
    if (!other || other === activeClient) continue;
    const account = accounts.find((a) => a.id === loginId);
    targets.push({ client: other, accountLabel: account?.username, loginId });
  }
  return targets;
}

// Only renewal waits for the deferred host. The page draws its own question.
export function PushNotificationPrompt() {
  const { client, username, isAuthenticated, isDemoMode, policyReady, accountId, relayBaseUrl } = usePushAccount();
  // Bumped when the background logins finish connecting: the renewal below
  // re-runs then so it reaches them too.
  const connectedAccountsRevision = useAuthStore(
    (state) => state.connectedAccountsRevision,
  );

  // Every login's Inbox only and muted folders. Compared by content: settings
  // sync can return a new object with the same muted folders.
  const filterKey = useNotificationFiltersKey();
  const lastFilterKey = useRef<string | null>(filterKey);

  // This host is on every page: it keeps what each login's filter is.
  useEffect(() => { startKeepingNotificationFilters(); }, []);

  // Accounts that already have push on get their registration touched up in
  // the background once per page load: expiry refreshed and the server-side
  // delivery filter installed or repaired.
  useEffect(() => {
    if (!policyReady || !isAuthenticated || !client || !accountId || isDemoMode) return;
    let cancelled = false;
    const resync = async (force = false) => {
      // One login at a time: they share the browser's single
      // PushSubscription, and a parallel re-create would race on it.
      for (const target of resyncTargets(client, username ?? undefined)) {
        if (cancelled) return;
        // Each login's own choices, not the active one's.
        await resyncWebPush({
          client: target.client,
          relayBaseUrl,
          accountLabel: target.accountLabel,
          ...pushFilterFor(target.loginId),
          force,
        });
      }
    };
    // A login's Inbox only and mute changes must reach its subscription even
    // after today's renewal. Coalesce clicks and restart an interrupted pass
    // with the current logins and relay once the full policy is ready.
    let timer: ReturnType<typeof setTimeout> | undefined;
    if (lastFilterKey.current !== null && !notificationFiltersChanged(lastFilterKey.current, filterKey)) {
      // A login that connected brings its filter along: the renewal sends it.
      lastFilterKey.current = filterKey;
      void resync();
    } else {
      lastFilterKey.current = null;
      timer = setTimeout(async () => {
        await resync(true);
        if (!cancelled) lastFilterKey.current = filterKey;
      }, FILTER_RESYNC_DELAY_MS);
    }
    // A long-open tab comes back to the foreground: renew the subscription
    // before the server's 7-day expiry (resyncWebPush runs at most daily) and
    // recreate one the browser dropped in the meantime.
    const onVisible = () => { if (document.visibilityState === 'visible') void resync(); };
    document.addEventListener('visibilitychange', onVisible);
    // The service worker saw the push service drop or replace the browser
    // subscription (pushsubscriptionchange in public/sw.js): the relay has to
    // learn the new endpoint now, not at the next daily pass.
    const onSwMessage = (event: MessageEvent) => {
      const kind = (event.data as { kind?: unknown } | null)?.kind;
      if (kind === 'pushsubscriptionchange') void resync(true);
    };
    navigator.serviceWorker?.addEventListener('message', onSwMessage);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      navigator.serviceWorker?.removeEventListener('message', onSwMessage);
    };
  }, [accountId, client, connectedAccountsRevision, filterKey, isAuthenticated, isDemoMode, policyReady, relayBaseUrl, username]);

  return null;
}
