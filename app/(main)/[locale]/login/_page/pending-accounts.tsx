"use client";

import { X } from "@/components/icons";
import { useAuthStore } from "@/stores/auth-store";
import { accountRefusedByDesktopPolicy } from "@/lib/desktop/refused-accounts";
import { IconButton } from "@/components/ui/icon-button";
import type { LoginPage } from "./use-login-page";

/** The accounts kept on this device that wait for a sign-in: one row each to sign in with, and a button to remove it. */
export function PendingAccounts({ page }: { page: LoginPage }) {
  const { accounts, clearError, desktopPolicy, error, isLoading, isMobileHandoff, oauthLoading, oauthOnly, passwordFallbackAvailable, passwordFallbackMode, passwordInputRef, pendingServersShown, reauthenticateId, setAccessToken, setFormData, setPasswordFallbackMode, setReauthenticateId, setSsoForAccount, setTotpCode, t, tSidebar } = page;
  return !isMobileHandoff && accounts.some((account) => account.awaitingSignIn) && (
    <ul data-testid="pending-accounts" aria-label={t("recent_accounts")} className="mb-5 divide-y divide-border border-y border-border">
      {accounts.filter((account) => account.awaitingSignIn).map((account) => (
        <li key={account.id} className="flex items-center gap-1 py-1">
          {/* The row is the button: an address and both actions don't fit side by side in the card. */}
          <button type="button" data-testid="pending-account-sign-in" className="-ms-2 min-w-0 flex-1 rounded-md px-2 py-1.5 text-start transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50" disabled={isLoading || oauthLoading || accountRefusedByDesktopPolicy(account, desktopPolicy)} onClick={() => {
              setReauthenticateId(account.id);
              setFormData({ username: account.username, password: "" });
              setTotpCode("");
              setAccessToken("");
              clearError();
              if (oauthOnly && !passwordFallbackMode) {
                // A kept password account has a password form to
                // return to; only an account that signed in at the
                // provider has to go through SSO again.
                if (account.authMode === 'oauth' || !passwordFallbackAvailable) setSsoForAccount(account.id);
                else {
                  setPasswordFallbackMode(true);
                  // The address is filled in: the password is what's missing.
                  setTimeout(() => passwordInputRef.current?.focus(), 50);
                }
              } else {
                setTimeout(() => passwordInputRef.current?.focus(), 50);
              }
            }}>
            <span className="block text-sm font-medium wrap-anywhere" dir="auto">{account.username}</span>
            {pendingServersShown && (
              <span className="block text-xs text-muted-foreground wrap-anywhere" dir="auto" data-testid="pending-account-server">{account.serverUrl}</span>
            )}
            <span className="block text-xs text-muted-foreground">{tSidebar("sign_in_again")}</span>
          </button>
          <IconButton className="shrink-0" data-testid="pending-account-remove" disabled={isLoading || oauthLoading} label={t("remove_account_from_list", { username: account.username })} title={t("remove_from_history")} onClick={() => {
              useAuthStore.getState().removeAccount(account.id);
              // It asked for just this.
              if (error === "name_in_use" || error === "account_limit") clearError();
              if (reauthenticateId === account.id) {
                setReauthenticateId(null);
                setFormData({ username: "", password: "" });
              }
            }}>
              <X aria-hidden="true" />
            </IconButton>
        </li>
      ))}
    </ul>
  );
}
