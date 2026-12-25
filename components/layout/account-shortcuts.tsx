"use client";

import { useEffect, useMemo } from "react";
import { usePathname } from "@/i18n/navigation";
import { sortDefaultFirst } from "@/lib/account-utils";
import { useDesktopPolicy } from "@/lib/desktop/policy";
import { accountRefusedByDesktopPolicy } from "@/lib/desktop/refused-accounts";
import { isAppShortcutBlocked } from "@/lib/keyboard";
import { useAccountStore } from "@/stores/account-store";
import { useAuthStore } from "@/stores/auth-store";
import { useUIStore } from "@/stores/ui-store";

/**
 * The place in the account list that Alt+1 … Alt+9 (⌥ on a Mac) picks,
 * counted from 0, or null (#2021). Read from the key's place on the digit row
 * (`code`), not its character: Option+1 types "¡" on a Mac, and AZERTY's digit
 * row types "&". Not the keypad, whose Alt+digits type characters on Windows,
 * and not with Shift, Ctrl or ⌘, so AltGr (Ctrl+Alt) still types its own.
 */
export function accountShortcutIndex(
  event: Pick<KeyboardEvent, "code" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "repeat">,
): number | null {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.repeat) return null;
  const match = /^Digit([1-9])$/.exec(event.code ?? "");
  return match ? Number(match[1]) - 1 : null;
}

/**
 * Alt+1 … Alt+9 switch to the account in that place of the account menu, as
 * picking its row there does. Mounted in the main window only: a pop-out
 * shows one message or one draft of the main window's account.
 */
export function AccountShortcutsHost() {
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const pathname = usePathname();
  const storedAccounts = useAccountStore((s) => s.accounts);
  const devicePolicy = useDesktopPolicy();
  // The account menu's order (components/layout/account-switcher.tsx): the
  // default first, then the rest as arranged there, without the ones the
  // device's policy refuses.
  const accounts = useMemo(
    () => sortDefaultFirst(
      devicePolicy.AllowedJmapServers.value
        ? storedAccounts.filter((account) => !accountRefusedByDesktopPolicy(account, devicePolicy))
        : storedAccounts,
    ),
    [storedAccounts, devicePolicy],
  );
  const onLoginPage = /(^|\/)login(\/|$)/.test(pathname ?? "");
  const listening = isAuthenticated && !onLoginPage && accounts.length > 1;

  useEffect(() => {
    if (!listening) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const index = accountShortcutIndex(event);
      if (index === null || isAppShortcutBlocked(event)) return;
      // An open composer or expanded quick reply (useComposingSurface) writes
      // from the account on screen; a key pressed beside it doesn't move away.
      if (useUIStore.getState().composingCount > 0) return;
      const account = accounts[index];
      const auth = useAuthStore.getState();
      if (!account) return;
      // Also for the account in use: that stops a switch away from it.
      if (account.id !== auth.activeAccountId) event.preventDefault();
      void auth.switchAccount(account.id);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [listening, accounts]);

  return null;
}
