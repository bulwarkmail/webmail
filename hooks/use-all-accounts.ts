"use client";

import { useCallback } from "react";
import { useRouter } from "@/i18n/navigation";
import { useSettingsStore } from "@/stores/settings-store";
import { usePolicyStore } from "@/stores/policy-store";
import { useAccountStore } from "@/stores/account-store";
import { leaveWhenAllowed } from "@/lib/leave-guard";
import { parkAppCommand, requestAppCommand, type AppCommand } from "@/lib/app-commands";
import { CROSS_VIEW_IDS, isUnifiedMailboxId } from "@/lib/jmap/types";

/**
 * Whether the folders of every account can be shown as one: the unified
 * mailbox is on, it may span accounts, and more than one is signed in. Then
 * the account menu offers "All accounts" next to the single accounts.
 */
export function useAllAccountsReachable(): boolean {
  const enableUnifiedMailbox = useSettingsStore((s) => s.enableUnifiedMailbox);
  const unifiedCrossAccount = useSettingsStore((s) => s.unifiedCrossAccount);
  const gate = usePolicyStore((s) => s.isFeatureEnabled("unifiedCrossAccountEnabled"));
  const connected = useAccountStore((s) => s.accounts.filter((a) => a.isConnected).length);
  return enableUnifiedMailbox && unifiedCrossAccount && gate && connected > 1;
}

/** A folder of "All accounts": one role across every account, or a cross view (All unread, ...). */
export function isAllAccountsMailbox(mailboxId: string | null | undefined): boolean {
  if (!mailboxId) return false;
  return isUnifiedMailboxId(mailboxId) || Object.values(CROSS_VIEW_IDS).includes(mailboxId);
}

/**
 * Runs a mail command from anywhere: on the mail page at once, from another
 * page by opening mail, which runs it once it is ready.
 */
export function useMailCommand(): (command: AppCommand) => void {
  const router = useRouter();
  return useCallback((command: AppCommand) => {
    if (requestAppCommand(command)) return;
    leaveWhenAllowed(() => {
      parkAppCommand(command);
      router.push("/");
    });
  }, [router]);
}
