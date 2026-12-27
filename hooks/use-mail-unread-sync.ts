"use client";

import { useEffect, useRef } from "react";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { changesAnyType, subscribePushStateChanges } from "@/lib/push-events";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { invalidateUnifiedMailboxes } from "@/stores/email/account-clients";
import { pendingInitialData } from "@/stores/email/folder-list";
import { hasMailDuty, useMailDutyActive } from "@/hooks/use-mail-duty";

/**
 * Keeps the signed-in login's folder list loaded and current on pages that are
 * not Mail, so its unread count - the rail's Mail badge, the favicon, the tab
 * title and the app badge - follows new mail everywhere (#2567), also after a
 * reload on Calendar, Contacts or Settings.
 *
 * Mail itself loads the folders and follows the pushes while one of its views
 * is on duty (useMailDataSync, see useMailDuty). While that is the case this
 * hook stays idle, so the requests and push handling are not done twice; when
 * the user leaves Mail it takes over, and hands back when Mail returns.
 */
export function useMailUnreadSync(): void {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const client = useAuthStore((s) => s.client);
  const mailDuty = useMailDutyActive();
  // The login whose folders are already kept current - by this hook on
  // another page, or by Mail when it was on duty for it. Kept when the duty
  // changes, so coming back from Mail does not refresh the list again.
  const ensured = useRef<IJMAPClient | null>(null);
  // Pushes are handled one at a time: a Mailbox delta starts from the state
  // the change before it reached.
  const queue = useRef<Promise<void>>(Promise.resolve());

  // The mailboxes restored from the boot snapshot on a reload belong to the
  // last session; refresh them once per login. A client shown by Mail is
  // already looked after by its bootstrap.
  useEffect(() => {
    if (!isAuthenticated || !client) {
      ensured.current = null;
      return;
    }
    if (mailDuty || hasMailDuty()) {
      ensured.current = client;
      return;
    }
    if (ensured.current === client) return;
    ensured.current = client;

    let cancelled = false;
    const load = async () => {
      // Let the page's effects run first: on Mail, useMailDuty registers the
      // mail view there and Mail's bootstrap owns the folders.
      await Promise.resolve();
      if (cancelled || hasMailDuty()) return;
      // login() already started the initial data load; wait for that one
      // instead of asking for the same Mailbox/get again.
      const pending = pendingInitialData(client);
      if (pending === "done") return;
      if (pending) {
        await pending.catch(() => {});
        if (cancelled || hasMailDuty()) return;
        if (useEmailStore.getState().mailboxes.length > 0) return;
      }
      if (cancelled || hasMailDuty()) return;
      await useEmailStore.getState().fetchMailboxes(client);
      // No mail list follows on this page to turn the loading flag off.
      if (!cancelled && !hasMailDuty()) useEmailStore.setState({ isLoading: false });
    };
    void load();
    return () => { cancelled = true; };
  }, [isAuthenticated, client, mailDuty]);

  // New mail on any page: the active login's folder counts follow its Mailbox
  // push changes. Other logins are kept by useProMultiAccountMailboxes; their
  // folder cache is dropped here too so that its refresh reads the server's
  // list instead of a cached one.
  useEffect(() => {
    if (!isAuthenticated || !client || mailDuty) return;
    let stopped = false;
    const stop = subscribePushStateChanges((change, changedClient, role) => {
      if (stopped || hasMailDuty()) return;
      invalidateUnifiedMailboxes(changedClient);
      if (role !== "active" || changedClient !== client) return;
      if (!changesAnyType(change, ["Mailbox"])) return;
      queue.current = queue.current.then(async () => {
        if (stopped || hasMailDuty()) return;
        const store = useEmailStore.getState();
        const applied = await store.applyMailboxDelta(changedClient, change.changed);
        if (!applied && !stopped && !hasMailDuty()) await useEmailStore.getState().fetchMailboxes(changedClient);
      }).catch(() => { /* the store keeps its last list */ });
    });
    return () => { stopped = true; stop(); };
  }, [isAuthenticated, client, mailDuty]);
}
