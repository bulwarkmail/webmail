"use client";

import { useEffect, useRef } from "react";
import { useNoMailView } from "@/hooks/use-mail-duty";
import { useProMultiAccountMailboxes } from "@/hooks/use-pro-multi-account-mailboxes";
import { subscribePushStateChanges } from "@/lib/push-events";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { invalidateUnifiedMailboxes } from "@/stores/email/account-clients";
import { initialDataUnderWay } from "@/stores/email/folder-list";
import { followFolderChange } from "@/stores/email/slices/push";

/** Time for a mail view that is still loading: it reads the folders itself. */
const MAIL_VIEW_GRACE_MS = 1000;

/** Whether the store's folders are the ones the server last told this login's push stream about. */
function foldersAreCurrent(client: IJMAPClient): boolean {
  const { mailboxes, mailboxSyncStates } = useEmailStore.getState();
  const state = mailboxSyncStates[client.getAccountId()];
  return mailboxes.length > 0 && !!state && client.isPushStreamLive() && state === client.getKnownState("Mailbox");
}

/** The folders with their counts and the quota, as the mail view expects to find them. */
async function loadFolders(client: IJMAPClient): Promise<void> {
  await initialDataUnderWay(client)?.catch(() => {});
  if (foldersAreCurrent(client)) return;
  let quotaCame = false;
  const { fetchMailboxes, fetchQuota } = useEmailStore.getState();
  await fetchMailboxes(client, { includeQuota: true, onQuotaResolved: () => { quotaCame = true; } });
  if (!quotaCame) void fetchQuota(client);
}

/**
 * Keeps the unread counts of the inboxes current while no mail view is on
 * the page: the badge on the tab and the app, the title and the rail show
 * them on Calendar, Contacts, Files and Settings too (#2567). The mail view
 * does this for as long as it is there.
 *
 * Only folder lists are read, no messages: once when the page starts without
 * them, then what the pushes say changed (PushBindingsHost).
 *
 * Renders nothing.
 */
export function InboxCountsHost() {
  const noMailView = useNoMailView();
  const client = useAuthStore((s) => (s.isAuthenticated ? s.client : null));
  const active = noMailView && !!client;
  /** The login whose folders were read on this page, here or by the mail view. */
  const readFor = useRef<IJMAPClient | null>(null);

  useProMultiAccountMailboxes(active);

  useEffect(() => {
    if (!client) return;
    if (!noMailView) {
      readFor.current = client;
      return;
    }
    const read = () => {
      readFor.current = client;
      void loadFolders(client);
    };
    const missing = () => readFor.current !== client || useEmailStore.getState().mailboxes.length === 0;
    const timer = setTimeout(() => { if (missing()) read(); }, MAIL_VIEW_GRACE_MS);
    const stop = subscribePushStateChanges((change, from, role) => {
      invalidateUnifiedMailboxes(from);
      if (role !== "active" || from !== client) return;
      if (useEmailStore.getState().mailboxes.length === 0) {
        if (readFor.current === client) read();
        return;
      }
      void followFolderChange(client, change, useEmailStore.getState);
    });
    return () => {
      clearTimeout(timer);
      stop();
    };
  }, [client, noMailView]);

  return null;
}
