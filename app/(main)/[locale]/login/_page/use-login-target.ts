"use client";

import { useParams, useSearchParams } from "next/navigation";
import { useAccountStore } from "@/stores/account-store";
import { useState, useEffect } from "react";
import { accountRefusedByDesktopPolicy } from "@/lib/desktop/refused-accounts";
import type { LoginShell } from "./use-login-shell";

/** What the link asks for: adding an account, or signing a named account in again, and whether the device's policy refuses every kept account. */
export function useLoginTarget(page: LoginShell) {
  const { desktopPolicy, tDesktopPolicy } = page;
  const params = useParams();
  const searchParams = useSearchParams();
  const isAddAccountMode = searchParams.get("mode") === "add-account";
  const accounts = useAccountStore((state) => state.accounts);
  const [reauthenticateId, setReauthenticateId] = useState<string | null>(() => searchParams.get("account"));
  const reauthenticateAccount = accounts.find((account) => account.id === reauthenticateId && account.awaitingSignIn);
  const [desktopPolicyNotice, setDesktopPolicyNotice] = useState<string | null>(null);
  // Whichever way someone got here: every account they have is on a server the device's
  // OS policy refuses for now. They wait, and come back when it's allowed again.
  useEffect(() => {
    const stored = useAccountStore.getState().accounts;
    if (stored.length > 0 && stored.every((account) => accountRefusedByDesktopPolicy(account, desktopPolicy))) {
      setDesktopPolicyNotice(tDesktopPolicy("server_refused"));
    }
  }, [desktopPolicy, tDesktopPolicy]);
  return { params, searchParams, isAddAccountMode, accounts, reauthenticateId, setReauthenticateId, reauthenticateAccount, desktopPolicyNotice, setDesktopPolicyNotice };
}

export type LoginTarget = ReturnType<typeof useLoginTarget>;
