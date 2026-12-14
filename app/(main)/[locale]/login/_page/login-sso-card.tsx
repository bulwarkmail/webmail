"use client";

import { AlertCircle, Loader2, LogIn, Password } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Block } from "@/components/boot-skeleton/kit";
import { BrowserSignInOption, DesktopPolicyAlert, DesktopNotice, ServerPicker, RememberMeBox } from "./login-options";
import type { LoginParts } from "./login-actions";

/** OAuth-only mode: server picker (if any) plus the SSO button. */
export function LoginSsoCard({ page, actions }: LoginParts) {
  const { clearError, inputRef, oauthDiscoveryDone, oauthIssuerMismatch, oauthLoading, oauthMetadata, passwordFallbackAvailable, selectedServer, setPasswordFallbackMode, showRememberMe, t } = page;
  const { browserSignInShown, handleOAuthLogin } = actions;
  return (
    <div className="space-y-4">
      <ServerPicker page={page} />
      <DesktopPolicyAlert page={page} />
      {oauthMetadata && showRememberMe && <RememberMeBox page={page} />}
      <BrowserSignInOption page={page} actions={actions} />
      {oauthMetadata ? (
        <Button
          type="button"
          variant={browserSignInShown ? "outline" : undefined}
          className="w-full"
          onClick={() => handleOAuthLogin()}
          disabled={oauthLoading}
        >
          {oauthLoading ? (
            <div className="flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              {t("signing_in")}
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <LogIn className="w-4 h-4" />
              {selectedServer?.oauth?.buttonLabel || t("sign_in_sso")}
            </div>
          )}
        </Button>
      ) : oauthDiscoveryDone ? (
        <div className="p-3 rounded-md border border-warning/30 bg-warning/5 flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-warning" aria-hidden="true" />
          <div className="flex-1 min-w-0">
            <p className="text-sm text-foreground leading-snug">
              {oauthIssuerMismatch ? t("error.oauth_issuer_mismatch") : t("error.oauth_discovery_failed")}
            </p>
          </div>
        </div>
      ) : (
        // Where the sign-in button goes once the provider answers.
        <Block className="w-full h-10 rounded-md" />
      )}
      <DesktopNotice page={page} />
      {passwordFallbackAvailable && (
        <button
          type="button"
          onClick={() => {
            clearError();
            setPasswordFallbackMode(true);
            setTimeout(() => inputRef.current?.focus(), 50);
          }}
          className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
        >
          <Password className="w-3.5 h-3.5" />
          {t("password_toggle")}
        </button>
      )}
    </div>
  );
}
