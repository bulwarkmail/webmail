"use client";

import { useAuthStore } from "@/stores/auth-store";
import { useMailUnreadSync } from "@/hooks/use-mail-unread-sync";
import { useProMultiAccountMailboxes } from "@/hooks/use-pro-multi-account-mailboxes";

/**
 * Keeps the unread mail number loaded and current on every page, not only on
 * Mail: the rail's Mail badge, the favicon, the tab title and the app badge
 * all read it (#2567). Renders nothing.
 */
export function MailUnreadHost() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  useMailUnreadSync();
  // With several logins the number also counts the other inboxes.
  useProMultiAccountMailboxes(isAuthenticated);
  return null;
}
