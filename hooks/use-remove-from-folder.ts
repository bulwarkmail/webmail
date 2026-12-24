"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { removalFolder } from "@/stores/email/moves";
import { restoreBatchesFor } from "@/stores/email/restore-points";
import { runBatchEmailAction, undoLabels, undoMoveAction } from "@/lib/email-action-toast";
import { localizeMailboxName } from "@/lib/mailbox-label";
import type { Email } from "@/lib/jmap/types";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

/**
 * "Remove from this folder" (#615): takes the messages out of the open folder
 * only, keeps them in their other folders, and toasts the outcome with Undo.
 */
export function useRemoveFromFolder(): (emails: Email[]) => Promise<void> {
  const emailStore = useEmailStoreApi();
  const t = useTranslations("notifications");
  const tSidebar = useTranslations("sidebar");
  const client = useAuthStore((state) => state.client);
  const removeFromMailbox = useEmailStore((state) => state.removeFromMailbox);

  return useCallback(async (emails: Email[]) => {
    if (!client || emails.length === 0) return;
    const folder = removalFolder(emailStore.getState());
    const mailbox = folder
      ? localizeMailboxName(folder.role, folder.name, (key) => tSidebar(`mailboxes.${key}`))
      : "";
    const restore = restoreBatchesFor(emailStore.getState, emails, client);
    await runBatchEmailAction(emailStore.getState, emailStore.setState, () => removeFromMailbox(client, emails), {
      success: t("removed_from_folder", { mailbox }),
      error: t("remove_from_folder_failed"),
      undo: undoMoveAction(emailStore.getState, client, restore, undoLabels(t)),
    });
  }, [emailStore, client, removeFromMailbox, t, tSidebar]);
}
