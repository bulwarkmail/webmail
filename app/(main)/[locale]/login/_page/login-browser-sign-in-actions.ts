"use client";

import { type DesktopBrowserSignInOutcome, runDesktopBrowserSignIn, runInstanceBrowserSignIn, browserSignInAvailable } from "@/lib/desktop/browser-sign-in";
import { parkSignInTarget } from "@/lib/auth/parked-sign-in";
import { jmapServerAllowedByDesktopPolicy, customServerAllowedByDesktopPolicy } from "@/lib/desktop/policy";
import { useAccountStore } from "@/stores/account-store";
import { freshLoginRequired } from "@/lib/app-lock/sign-out";
import { loginHintFrom } from "@/lib/auth/login-hint";
import { useAuthStore } from "@/stores/auth-store";
import { forgetDesktopServer } from "@/lib/desktop/bridge";
import { getPathPrefix } from "@/lib/browser-navigation";
import type { LoginSuggestionActions } from "./login-suggestion-actions";
import type { LoginPage } from "./use-login-page";

const serverTooOld = () => useAuthStore.getState().error === "server_too_old";

/** Sign-in with the system browser in the desktop app: the server's own page (standalone) or the instance's. */
export function createLoginBrowserSignInActions(page: LoginPage & LoginSuggestionActions) {
  const { accessToken, configuredServerUrl, customServerMode, desktopPolicy, desktopSignInEnabled, formData, hasServerList, inputRef, isAddAccountMode, jmapEndpoint, params, persistProviderSession, persistSession, reauthenticateAccount, rememberMeEnabled, resolveCustomServer, router, saveUsername, serverFieldOpen, serverUrl, setDesktopNotice, setDesktopPolicyNotice, setDesktopWaiting, setEmailNeeded, signInWithToken, tBrowser, tDesktop, tDesktopPolicy, typedAddress } = page;
  /** What the user sees when a browser sign-in ends without one. Cancelling says nothing. */
  const showBrowserSignInOutcome = (outcome: DesktopBrowserSignInOutcome) => {
    setDesktopWaiting(false);
    if (outcome.kind === "policy") setDesktopPolicyNotice(tDesktopPolicy("server_refused"));
    else if (outcome.kind === "denied") setDesktopNotice(tBrowser("declined"));
    else if (outcome.kind === "declined") setDesktopNotice(tDesktop("server_declined"));
    else if (outcome.kind === "invalid") setDesktopNotice(tDesktop("server_invalid"));
    else if (outcome.kind === "timeout") setDesktopNotice(tBrowser("timed_out"));
    else if (outcome.kind === "no_browser") setDesktopNotice(tBrowser("no_browser"));
    // A server too old for Bulwark is the sign-in's own error, which the page shows already.
    else if (outcome.kind === "failed" && !serverTooOld()) setDesktopNotice(tBrowser("failed"));
  };

  /** The server's or the instance's own sign-in page in the system browser. */
  const handleBrowserSignIn = async () => {
    parkSignInTarget(reauthenticateAccount?.id);
    setDesktopNotice(null);
    setDesktopPolicyNotice(null);
    // Spelled out, not IS_DESKTOP_BUILD: only this form keeps the route out of other
    // builds' bundles, which Lite's check on API strings relies on.
    if (process.env.NEXT_PUBLIC_BULWARK_DESKTOP === '1') {
      let target = reauthenticateAccount?.serverUrl || jmapEndpoint.trim();
      if (customServerMode) {
        // The address first: the server is found from it. A server typed by hand needs none.
        if (!typedAddress && !serverFieldOpen) {
          setEmailNeeded(true);
          inputRef.current?.focus();
          return;
        }
        const resolved = await resolveCustomServer();
        if (!resolved) return;
        target = resolved;
      } else if (!target) {
        setDesktopNotice(tDesktop("server_needed"));
        return;
      }
      if (!jmapServerAllowedByDesktopPolicy(target, desktopPolicy)) {
        setDesktopPolicyNotice(tDesktopPolicy("server_refused"));
        return;
      }
      setDesktopWaiting(true);
      const outcome = await runDesktopBrowserSignIn({
        serverUrl: target,
        slot: reauthenticateAccount?.cookieSlot ?? useAccountStore.getState().getNextCookieSlot(),
        remember: persistProviderSession,
        addAccount: isAddAccountMode,
        fresh: freshLoginRequired(),
        loginHint: loginHintFrom(typedAddress),
        redeem: (server, code, verifier, redirectUri) => useAuthStore.getState().loginWithOAuth(server, code, verifier, redirectUri),
        tryPassword: async ({ username, password, totp }) => {
          if (await useAuthStore.getState().login(target, username, password, totp, persistSession, ...(reauthenticateAccount ? [reauthenticateAccount.id] as const : []))) {
            if (!rememberMeEnabled || persistSession) saveUsername(username);
            return { ok: true };
          }
          const failed = useAuthStore.getState().error;
          return { ok: false, error: failed === "invalid_credentials" || failed === "totp_required" ? failed : "other" };
        },
      });
      if (outcome.kind === "signed-in") {
        setDesktopWaiting(false);
        router.push('/');
        return;
      }
      forgetDesktopServer(target, "failed");
      showBrowserSignInOutcome(outcome);
      return;
    }
    // A server the device's OS policy refuses, where it's known up front. With a list of
    // servers the browser picks, and the redeem below is what checks.
    if (!hasServerList && serverUrl && !jmapServerAllowedByDesktopPolicy(serverUrl, desktopPolicy)) {
      setDesktopPolicyNotice(tDesktopPolicy("server_refused"));
      return;
    }
    setDesktopWaiting(true);
    const outcome = await runInstanceBrowserSignIn({
      base: `${window.location.origin}${getPathPrefix(params.locale as string)}`,
      locale: params.locale as string,
      fresh: freshLoginRequired(),
      loginHint: loginHintFrom(formData.username),
    });
    if (outcome.kind !== "code") {
      showBrowserSignInOutcome(outcome);
      return;
    }
    const redeemed = await useAuthStore.getState().loginWithDesktopHandoff(outcome.code, outcome.verifier, {
      remember: persistProviderSession,
      rememberPassword: persistSession,
      allowedServers: desktopPolicy.AllowedJmapServers.value,
      // The same rule as the field for a server of one's own on this page.
      customServersAllowed: customServerAllowedByDesktopPolicy(desktopPolicy) || !configuredServerUrl,
    });
    setDesktopWaiting(false);
    if (redeemed === "ok") router.push('/');
    else if (redeemed === "blocked") setDesktopPolicyNotice(tDesktopPolicy("server_refused"));
    else if (!serverTooOld()) setDesktopNotice(tBrowser("failed"));
  };

  const browserSignInShown = browserSignInAvailable() && desktopSignInEnabled;
  // Once a password (or token) is typed, "Sign in" is what the user means: it becomes the
  // main button and "Sign in with your browser" the other way.
  const formSignInPreferred = signInWithToken ? accessToken.trim() !== "" : formData.password !== "";
  const browserSignInPrimary = browserSignInShown && !formSignInPreferred;
  return { showBrowserSignInOutcome, handleBrowserSignIn, browserSignInShown, formSignInPreferred, browserSignInPrimary };
}
