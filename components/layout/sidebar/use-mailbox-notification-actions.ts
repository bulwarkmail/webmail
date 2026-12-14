"use client";

import { useAuthStore } from "@/stores/auth-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useMemo } from "react";
import { type MailboxNotificationActions } from "@/components/layout/mailbox-context-menu";
import { serverSupportsEmailPush } from "@/lib/web-push";
import { Mailbox } from "@/lib/jmap/types";
import { type NotificationMutes, isMailboxMuted, isAccountMuted, mailboxOverridesForAccount, setMailboxMuted, setAccountMuted, resetMailboxMutes } from "@/lib/notification-mutes";

/**
 * What the folder menu offers for notifications: muting a folder or a whole
 * account, where the server's emailPush filter can do it.
 */
export function useMailboxNotificationActions() {
  // Muting only takes effect through the server's emailPush filter, so the
  // menu offers it only where that exists, like the "Inbox only" setting.
  const authClient = useAuthStore((s) => s.client);
  const notificationMutes = useSettingsStore((s) => s.notificationMutes);
  const notificationActions = useMemo<MailboxNotificationActions | undefined>(() => {
    if (!authClient || !serverSupportsEmailPush(authClient)) return undefined;
    const accountOf = (accountId?: string) => accountId || authClient.getAccountId();
    const mailboxRef = (mailbox: Mailbox) => [accountOf(mailbox.accountId), mailbox.originalId || mailbox.id] as const;
    const save = (next: NotificationMutes) => useSettingsStore.getState().updateSetting('notificationMutes', next);
    return {
      isMailboxMuted: (mailbox) => isMailboxMuted(notificationMutes, ...mailboxRef(mailbox)),
      isAccountMuted: (accountId) => isAccountMuted(notificationMutes, accountOf(accountId)),
      hasFolderSettings: (accountId) => {
        const { muted, unmuted } = mailboxOverridesForAccount(notificationMutes, accountOf(accountId));
        return muted.length + unmuted.length > 0;
      },
      setMailboxMuted: (mailbox, muted) => save(setMailboxMuted(notificationMutes, ...mailboxRef(mailbox), muted)),
      setAccountMuted: (accountId, muted) => save(setAccountMuted(notificationMutes, accountOf(accountId), muted)),
      resetFolderSettings: (accountId) => save(resetMailboxMutes(notificationMutes, accountOf(accountId))),
    };
  }, [authClient, notificationMutes]);
  return { notificationActions };
}
