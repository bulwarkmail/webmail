"use client";

import { useRef, useCallback, useEffect } from "react";
import { jmapServerAllowedByDesktopPolicy } from "@/lib/desktop/policy";
import { webAppHandoffNeeded, newWebAppVerifier, type PendingWebAppSignIn, WEB_APP_PENDING_MS, saveWebAppSignIn, readWebAppSignIn } from "@/lib/auth/web-app-handoff-client";
import { getPathPrefix, apiFetch } from "@/lib/browser-navigation";
import { clearClientOAuthFlow, clearMobileHandoff, parkMobileHandoff, parkSignInTarget } from "@/lib/auth/parked-sign-in";
import { loginHintFrom } from "@/lib/auth/login-hint";
import { freshLoginRequired } from "@/lib/app-lock/sign-out";
import { consumeSignedOut, claimAutoSsoAttempt } from "@/lib/auto-sso-guards";
import type { LoginShell } from "./use-login-shell";
import type { LoginTarget } from "./use-login-target";
import type { LoginHandoff } from "./use-login-handoff";
import type { LoginConfig } from "./use-login-config";
import type { LoginServerState } from "./use-login-server-state";
import type { LoginFormState } from "./use-login-form-state";
import type { LoginLiteProbes } from "./use-login-lite-probes";

/** The provider sign-in the server runs, and starting it on its own (AUTO_SSO). */
export function useLoginServerSso(page: LoginShell & LoginTarget & LoginHandoff & LoginConfig & LoginServerState & LoginFormState & LoginLiteProbes) {
  const { autoSsoEnabled, desktopPolicy, formData, isAddAccountMode, isAuthenticated, isDesktopHandoff, isMobileHandoff, jmapServers, mobileChallenge, mobileRedirectUri, mobileState, oauthDiscoveryDone, oauthMetadata, oauthOnly, params, passwordFallbackMode, persistProviderSession, reauthenticateAccount, searchParams, selectedServer, serverUrl, setDesktopPolicyNotice, setHandoffError, setOauthLoading, setWebAppPending, tDesktopPolicy, webAppPending } = page;
  // Auto-SSO: when enabled with OAUTH_ONLY, skip the login page entirely
  const ssoError = searchParams.get("sso_error");
  const autoSsoTriggered = useRef(false);
  // Read once per mount: a ref survives the effect re-runs, the flag does not.
  const signedOutOnPurpose = useRef<boolean | null>(null);

  const startServerSideSso = useCallback(async (serverIdOverride?: string) => {
    // The device's OS policy, as for a password: nothing starts towards a refused server.
    if (serverUrl && !jmapServerAllowedByDesktopPolicy(serverUrl, desktopPolicy)) {
      setDesktopPolicyNotice(tDesktopPolicy("server_refused"));
      return;
    }
    setOauthLoading(true);
    try {
      const webApp = !isMobileHandoff && webAppHandoffNeeded() ? await newWebAppVerifier() : null;
      const prefix = getPathPrefix(params.locale as string);
      const redirectUri = `${window.location.origin}${prefix}/${params.locale}/auth/callback`;
      // In mobile-handoff mode the callback page needs to know it should
      // redirect into the app rather than into /mail. Stash the params in
      // sessionStorage so the same-tab callback can read them - the SSO
      // pending cookie carries the authoritative copy server-side too.
      // What an abandoned sign-in left in this tab must not claim the answer to this one.
      clearClientOAuthFlow();
      if (isMobileHandoff) parkMobileHandoff(mobileRedirectUri, mobileState);
      else clearMobileHandoff();
      parkSignInTarget(reauthenticateAccount?.id);
      const res = await apiFetch('/api/auth/sso/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          redirect_uri: redirectUri,
          locale: params.locale,
          server_id: serverIdOverride ?? selectedServer?.id,
          remember: persistProviderSession,
          ...(webApp ? {
            web_app_code_challenge: webApp.challenge,
            ...(isAddAccountMode ? { select_account: true } : {}),
            ...(loginHintFrom(formData.username) ? { login_hint: loginHintFrom(formData.username) } : {}),
          } : {}),
          // In the browser the desktop app opened, its word counts: the flag is in the app.
          ...(freshLoginRequired() || (isDesktopHandoff && searchParams.get("fresh_login") === "1") ? { fresh_login: true } : {}),
          ...(isMobileHandoff
            ? {
                mobile_redirect_uri: mobileRedirectUri,
                mobile_state: mobileState,
                ...(mobileChallenge ? { mobile_code_challenge: mobileChallenge } : {}),
              }
            : {}),
        }),
      });

      if (!res.ok) {
        setOauthLoading(false);
        // The app is waiting on this tab, so it can't just stay quiet here.
        if (isDesktopHandoff) setHandoffError("server_error");
        return;
      }

      const { authorize_url, state: ssoState } = await res.json();

      if (webApp) {
        const waiting: PendingWebAppSignIn = {
          state: ssoState,
          verifier: webApp.verifier,
          expiresAt: Date.now() + WEB_APP_PENDING_MS,
          ...(reauthenticateAccount ? { accountId: reauthenticateAccount.id } : {}),
        };
        saveWebAppSignIn(waiting);
        setWebAppPending(waiting);
        setOauthLoading(false);
      }

      // Navigate to the authorize URL
      const isIframe = (() => { try { return window.self !== window.top; } catch { return true; } })();
      if (isIframe) {
        // In an iframe, try top-level navigation
        try {
          window.top!.location.href = authorize_url;
        } catch {
          // Cross-origin restriction - fall back to current frame
          window.location.href = authorize_url;
        }
      } else {
        window.location.href = authorize_url;
      }
    } catch {
      setOauthLoading(false);
    }
  }, [params.locale, selectedServer?.id, serverUrl, desktopPolicy, tDesktopPolicy, persistProviderSession, isMobileHandoff, isDesktopHandoff, searchParams, mobileRedirectUri, mobileState, mobileChallenge, reauthenticateAccount, isAddAccountMode, formData.username, setDesktopPolicyNotice, setHandoffError, setOauthLoading, setWebAppPending]);

  useEffect(() => {
    // After signing out, show the login page rather than signing straight
    // back in through a provider session that outlived the sign-out (#905).
    if (signedOutOnPurpose.current === null) signedOutOnPurpose.current = consumeSignedOut();
    if (signedOutOnPurpose.current) return;
    if (!autoSsoEnabled || !oauthOnly || !oauthDiscoveryDone || !oauthMetadata) return;
    if (passwordFallbackMode) return;
    if (ssoError || isAddAccountMode || isAuthenticated) return;
    if (autoSsoTriggered.current) return;
    if (webAppPending || (webAppHandoffNeeded() && readWebAppSignIn())) return;
    // With a multi-server list the target isn't implied - auto-redirecting
    // would silently pin every user to the first entry and make the picker
    // unreachable. Let them choose and press the button instead (issue #799).
    if (jmapServers.length > 1) return;

    // Guard against redirect loops: a round trip that comes back here soon
    // after the last one failed, so stay on the page (#1819).
    if (!claimAutoSsoAttempt()) return;

    autoSsoTriggered.current = true;
    startServerSideSso();
  }, [autoSsoEnabled, oauthOnly, oauthDiscoveryDone, oauthMetadata, passwordFallbackMode, ssoError, isAddAccountMode, isAuthenticated, jmapServers.length, startServerSideSso, webAppPending]);
  return { ssoError, autoSsoTriggered, signedOutOnPurpose, startServerSideSso };
}

export type LoginServerSso = ReturnType<typeof useLoginServerSso>;
