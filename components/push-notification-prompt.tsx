"use client";

import { useEffect, useRef } from "react";
import { usePushAccount } from "@/hooks/use-push-account";
import { useAccountStore } from "@/stores/account-store";
import { useAuthStore } from "@/stores/auth-store";
import { useSettingsStore } from "@/stores/settings-store";
import { resyncWebPush } from "@/lib/web-push";

export const MUTES_RESYNC_DELAY_MS = 1_000;

interface ResyncTarget {
  client: NonNullable<ReturnType<typeof useAuthStore.getState>["client"]>;
  accountLabel?: string;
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
  const targets: ResyncTarget[] = [{ client: activeClient, accountLabel: activeLabel }];
  const auth = useAuthStore.getState();
  const others = auth.getAllConnectedClients?.() ?? new Map();
  if (others.size === 0) return targets;
  const accounts = useAccountStore.getState().accounts;
  for (const [loginId, other] of others) {
    if (!other || other === activeClient) continue;
    const account = accounts.find((a) => a.id === loginId);
    targets.push({ client: other, accountLabel: account?.username });
  }
  return targets;
}

// Only renewal waits for the deferred host. The page draws its own question.
export function PushNotificationPrompt() {
  const { client, username, isAuthenticated, isDemoMode, pushNotifyInboxOnly, policyReady, accountId, relayBaseUrl } = usePushAccount();
  // Bumped when the background logins finish connecting: the renewal below
  // re-runs then so it reaches them too.
  const connectedAccountsRevision = useAuthStore(
    (state) => state.connectedAccountsRevision,
  );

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
        await resyncWebPush({
          client: target.client,
          relayBaseUrl,
          accountLabel: target.accountLabel,
          inboxOnly: pushNotifyInboxOnly,
          mutes: useSettingsStore.getState().notificationMutes,
          force,
        });
      }
    };
    void resync();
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
      document.removeEventListener('visibilitychange', onVisible);
      navigator.serviceWorker?.removeEventListener('message', onSwMessage);
    };
  }, [accountId, client, connectedAccountsRevision, isAuthenticated, isDemoMode, policyReady, pushNotifyInboxOnly, relayBaseUrl, username]);

  // Muting a folder or account changes the server-side push filter, which the
  // daily renewal above would only send tomorrow. Send it to every login with
  // push on now, after a short pause so a few clicks in a row make one update.
  // Compared by content: a settings sync hands back an equal but new object.
  const notificationMutes = useSettingsStore((state) => state.notificationMutes);
  const mutesKey = JSON.stringify(notificationMutes);
  const lastMutesKey = useRef(mutesKey);
  useEffect(() => {
    if (lastMutesKey.current === mutesKey) return;
    lastMutesKey.current = mutesKey;
    if (!policyReady || !isAuthenticated || !client || isDemoMode) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      for (const target of resyncTargets(client, username ?? undefined)) {
        if (cancelled) return;
        await resyncWebPush({
          client: target.client,
          relayBaseUrl,
          accountLabel: target.accountLabel,
          inboxOnly: useSettingsStore.getState().pushNotifyInboxOnly,
          mutes: useSettingsStore.getState().notificationMutes,
          force: true,
        });
      }
    }, MUTES_RESYNC_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // Only a change of the mutes should send an update; the rest is read live.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mutesKey]);

  return null;
}
