"use client";

import { useEffect } from "react";
import { useAccountStore } from "@/stores/account-store";
import { loginOfTab, useProTabStore } from "@/stores/pro-tab-store";

/**
 * Closes the tabs of an account that left the account list: signed out here, removed, or
 * gone since the shell was last open (another window, the standard layout). One that only
 * has to sign in again is still in the list and keeps its tabs: they show its mail again.
 */
export function useProTabLogins(enabled: boolean): void {
  const accounts = useAccountStore((s) => s.accounts);
  useEffect(() => {
    // No list says nothing (demo mode has none), rather than that everyone left.
    if (!enabled || accounts.length === 0) return;
    const here = new Set(accounts.map((account) => account.id));
    const { tabs, closedTabs, closeLoginTabs } = useProTabStore.getState();
    const gone = new Set([...tabs, ...closedTabs].map(loginOfTab).filter((login): login is string => !!login && !here.has(login)));
    for (const login of gone) closeLoginTabs(login);
  }, [enabled, accounts]);
}
