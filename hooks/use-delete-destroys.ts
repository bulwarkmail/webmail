"use client";

import { useMemo } from "react";
import type { Email } from "@/lib/jmap/types";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { useSettingsStore } from "@/stores/settings-store";
import { destroyingFoldersOf, destroysOnDelete, folderIdsOf } from "@/stores/email/deletes";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

/**
 * Whether Delete destroys every one of `emails` (deleteDestroys), for a
 * label such as "Delete forever": subscribed to the two settings, the client
 * and the folder lists it depends on, so the label follows a change at once.
 * Without messages, the folder's rule (`role`).
 */
export function useDeleteDestroys(emails: readonly Email[] | null | undefined, role: string | null | undefined): boolean {
  const emailStore = useEmailStoreApi();
  const deleteAction = useSettingsStore((state) => state.deleteAction);
  const permanentlyDeleteJunk = useSettingsStore((state) => state.permanentlyDeleteJunk);
  const client = useAuthStore((state) => state.client);
  // The folders deleteDestroys looks the Trash and Junk up in.
  const mailboxes = useEmailStore((state) => state.mailboxes);
  const accountMailboxes = useEmailStore((state) => state.accountMailboxes);
  return useMemo(() => {
    const settings = { deleteAction, permanentlyDeleteJunk };
    if (deleteAction === "permanent") return true;
    if (!client || !emails || emails.length === 0) {
      return role === "trash" || (role === "junk" && permanentlyDeleteJunk);
    }
    return emails.every((email) => {
      const found = destroyingFoldersOf(emailStore.getState, email, client);
      return !!found && destroysOnDelete(folderIdsOf(email), found.folders, settings);
    });
    // The folder lists are read through destroyingFoldersOf; listed so a change redraws.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emails, role, deleteAction, permanentlyDeleteJunk, client, mailboxes, accountMailboxes]);
}
