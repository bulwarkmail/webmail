"use client";

import { AlertCircle, Loader2, LogIn } from "@/components/icons";
import { cancelLiteLogin } from "@/lib/auth/lite-tokens";
import { IS_LITE } from "@/lib/lite";
import { Button } from "@/components/ui/button";
import { LoginServerField } from "@/components/auth/login-server-field";
import { serverHostLabel } from "@/lib/auth/mail-server-address";
import { IS_DESKTOP_BUILD } from "@/lib/desktop/flag";
import { BrowserSignInOption, DesktopPolicyAlert, DesktopNotice, ServerPicker, OtherOAuthButtons, RememberMeBox, otherOAuthServers } from "./login-options";
import { UsernameField, PasswordField, TokenField, TotpField, TokenToggle } from "./login-form-fields";
import type { LoginParts } from "./login-actions";

/** The sign-in form: address, server, password or token, code, remember me, and the SSO buttons under it. */
export function LoginPasswordForm({ page, actions }: LoginParts) {
  const { autoServer, canLookUpServer, customServerMode, isLoading, jmapEndpoint, liteOAuthFailed, liteSsoOffered, liteSsoRequired, lookupForAddress, oauthDiscoveryDone, oauthIssuerMismatch, oauthLoading, oauthMetadata, selectedServer, serverChanging, serverError, serverFieldOpen, serverInputRef, serverOauthEnabled, setJmapEndpoint, setServerChanging, setServerEditing, setServerError, setServerFocusRequest, showRememberMe, t, tCommonP3, unsupportedMailProvider } = page;
  const { browserSignInPrimary, handleOAuthLogin, handleSubmit } = actions;
  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <fieldset disabled={isLoading} className="space-y-4">
        <ServerPicker page={page} />

        {!customServerMode && <BrowserSignInOption page={page} actions={actions} />}

        <UsernameField page={page} actions={actions} />

        {customServerMode && (
          <LoginServerField
            ref={serverInputRef}
            lookup={canLookUpServer ? lookupForAddress?.status ?? "idle" : "idle"}
            server={autoServer}
            editing={serverFieldOpen}
            value={jmapEndpoint}
            onChange={(value) => {
              setJmapEndpoint(value);
              setServerEditing(true);
              setServerError(null);
            }}
            onEdit={() => {
              setJmapEndpoint(autoServer ? serverHostLabel(autoServer) : "");
              setServerEditing(true);
              setServerChanging(true);
              setServerFocusRequest((n) => n + 1);
            }}
            changing={serverChanging}
            provider={unsupportedMailProvider}
            error={serverError}
            showTrouble={!IS_DESKTOP_BUILD}
          />
        )}

        {customServerMode && <BrowserSignInOption page={page} actions={actions} />}

        <PasswordField page={page} />

        <TokenField page={page} />

        <TotpField page={page} />

        <TokenToggle page={page} />

        {/* Remember me, for the password and the SSO buttons below */}
        {showRememberMe && <RememberMeBox page={page} />}
      </fieldset>

      {IS_LITE && isLoading && (
        <Button type="button" variant="outline" className="w-full" data-testid="login-cancel" onClick={cancelLiteLogin}>
          {tCommonP3("cancel")}
        </Button>
      )}

      <Button
        type="submit"
        data-testid="login-submit"
        variant={browserSignInPrimary ? "outline" : undefined}
        className="w-full"
        disabled={isLoading || (liteSsoRequired && oauthLoading)}
      >
        {isLoading || (liteSsoRequired && oauthLoading) ? (
          <div className="flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            {t("signing_in")}
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <LogIn className="w-4 h-4" />
            {liteSsoRequired ? t("sign_in_sso") : t("sign_in")}
          </div>
        )}
      </Button>

      {(oauthMetadata || liteSsoOffered || otherOAuthServers(page).length > 0) && (
        <>
          <div className="flex items-center gap-3 text-xs text-muted-foreground my-2">
            <span aria-hidden="true" className="h-px flex-1 bg-border" />
            <span>{t("or")}</span>
            <span aria-hidden="true" className="h-px flex-1 bg-border" />
          </div>

          {(oauthMetadata || liteSsoOffered) && (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              onClick={() => handleOAuthLogin()}
              disabled={oauthLoading || isLoading}
            >
              {oauthLoading ? (
                <Loader2 className="w-4 h-4 animate-spin me-2" />
              ) : (
                <LogIn className="w-4 h-4 me-2" />
              )}
              {selectedServer?.oauth?.buttonLabel || t("sign_in_sso")}
            </Button>
          )}
          <OtherOAuthButtons page={page} actions={actions} />
        </>
      )}

      <DesktopPolicyAlert page={page} />
      <DesktopNotice page={page} />
      {((serverOauthEnabled && oauthDiscoveryDone && !oauthMetadata) || liteOAuthFailed) && (
        <div className="mt-2 p-3 rounded-md border border-warning/30 bg-warning/5 flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-warning" aria-hidden="true" />
          <div className="flex-1 min-w-0">
            <p className="text-sm text-foreground leading-snug">
              {oauthIssuerMismatch && !liteOAuthFailed ? t("error.oauth_issuer_mismatch") : t("error.oauth_discovery_failed")}
            </p>
          </div>
        </div>
      )}
    </form>
  );
}
