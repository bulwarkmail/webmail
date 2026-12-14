"use client";

import { useState, useRef, useEffect } from "react";
import { LITE_OAUTH_AVAILABLE } from "@/lib/auth/lite-oauth";
import { claimAutoSsoAttempt, consumeSignedOut } from "@/lib/auto-sso-guards";
import type { LoginTarget } from "./use-login-target";
import type { LoginConfig } from "./use-login-config";
import type { LoginServerState } from "./use-login-server-state";
import type { LoginFormState } from "./use-login-form-state";
import type { LoginLiteProbes } from "./use-login-lite-probes";
import type { LoginServerLookup } from "./use-login-server-lookup";
import type { LoginServerSso } from "./use-login-server-sso";

/** Provider sign-ins the page starts without a click: a kept account with OAUTH_ONLY, ?sso=1 from the admin page, and a Lite link that names an account at an outside provider. */
export function useLoginSsoTriggers(page: LoginTarget & LoginConfig & LoginServerState & LoginFormState & LoginLiteProbes & LoginServerLookup & LoginServerSso) {
  const { isAddAccountMode, isAuthenticated, jmapServers, liteSsoRequired, loginHint, oauthDiscoveredFor, oauthDiscoveryDone, oauthLoading, oauthMetadata, probeTarget, reauthenticateAccount, searchParams, selectedServer, serverOauthEnabled, serverUrl, signedOutOnPurpose, ssoError, typedAddress } = page;
  // "Sign in again" on a kept account with OAUTH_ONLY: there is no password
  // form to fill in, so it starts SSO for that account (#1934). Once the
  // account is selected and its server's provider is known. handleOAuthLogin
  // is defined below the early returns, hence the ref.
  const [ssoForAccount, setSsoForAccount] = useState<string | null>(null);
  const handleOAuthLoginRef = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    if (!ssoForAccount || reauthenticateAccount?.id !== ssoForAccount) return;
    if (!LITE_OAUTH_AVAILABLE && (!oauthDiscoveryDone || oauthDiscoveredFor !== `${serverUrl}#${selectedServer?.id ?? ""}`)) return;
    setSsoForAccount(null);
    // No provider found: the page already says so where the SSO button would be.
    if (LITE_OAUTH_AVAILABLE || oauthMetadata) void handleOAuthLoginRef.current?.();
  }, [ssoForAccount, reauthenticateAccount?.id, oauthDiscoveryDone, oauthDiscoveredFor, serverUrl, selectedServer?.id, oauthMetadata]);

  // "Sign in with SSO" on the admin sign-in page leads here with ?sso=1:
  // the provider sign-in starts as the button would, once. With several
  // servers there is none to start for, so the user picks. Not again soon
  // after the last attempt (#1819), so one that comes back failed can't
  // loop. No dependency list, like the effect below: the handler's ref is
  // set during render.
  const ssoRequested = searchParams.get("sso") === "1";
  const ssoRequestTriggered = useRef(false);
  useEffect(() => {
    if (!ssoRequested || ssoRequestTriggered.current || ssoError || oauthLoading) return;
    // A browser that is signed in already is on its way to the mailbox.
    if (isAuthenticated && !isAddAccountMode) return;
    if (jmapServers.length > 1) return;
    if (!serverOauthEnabled || !oauthDiscoveryDone || !oauthMetadata || !handleOAuthLoginRef.current) return;
    ssoRequestTriggered.current = true;
    if (!claimAutoSsoAttempt()) return;
    void handleOAuthLoginRef.current();
  });

  // Lite on Stalwart: a link that names the account (?login_hint=) and an
  // account that signs in at an outside provider start that sign-in once,
  // as the button would (#1860). Not after a sign-out on purpose (#905), nor
  // again soon after the last attempt (#1819), so a failed one can't loop.
  // startLiteOAuth is defined below the early returns, hence the ref; and
  // no dependency list, so a render that set the ref runs the check again.
  const startLiteOAuthRef = useRef<((liteServerUrl: string) => Promise<void>) | null>(null);
  const liteHintSsoTriggered = useRef(false);
  useEffect(() => {
    if (!liteSsoRequired || !loginHint || typedAddress !== loginHint || !startLiteOAuthRef.current) return;
    if (liteHintSsoTriggered.current || oauthLoading || isAddAccountMode || isAuthenticated) return;
    if (signedOutOnPurpose.current === null) signedOutOnPurpose.current = consumeSignedOut();
    if (signedOutOnPurpose.current) return;
    liteHintSsoTriggered.current = true;
    if (!claimAutoSsoAttempt()) return;
    void startLiteOAuthRef.current(probeTarget);
  });
  return { ssoForAccount, setSsoForAccount, handleOAuthLoginRef, ssoRequested, ssoRequestTriggered, startLiteOAuthRef, liteHintSsoTriggered };
}

export type LoginSsoTriggers = ReturnType<typeof useLoginSsoTriggers>;
