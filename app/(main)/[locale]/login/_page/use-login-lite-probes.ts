"use client";

import { useEffect, useState } from "react";
import { normalizeServerInput } from "@/lib/auth/mail-server-address";
import { IS_LITE, getLiteInjectedClientId } from "@/lib/lite";
import { probeLiteTokenLogin } from "@/lib/auth/lite-tokens";
import { type LiteOAuthDiscovery, LITE_OAUTH_AVAILABLE, liteDiscoverOAuth } from "@/lib/auth/lite-oauth";
import { useDocumentTitle } from "@/hooks/use-document-title";
import type { LoginShell } from "./use-login-shell";
import type { LoginTarget } from "./use-login-target";
import type { LoginHandoff } from "./use-login-handoff";
import type { LoginConfig } from "./use-login-config";
import type { LoginServerState } from "./use-login-server-state";
import type { LoginFormState } from "./use-login-form-state";


/** The domain of a complete address (`user@example.com`), or '' while it is still being typed. */
function completeAddressDomain(username: string): string {
  const match = /^[^@\s]+@([^@\s]+\.[^@\s.]+)$/.exec(username.trim());
  return match ? match[1].toLowerCase() : "";
}

/** The theme on first paint, whether a session can be remembered (Lite asks the server for token login), which provider signs a Lite account in, and the tab's title. */
export function useLoginLiteProbes(page: LoginShell & LoginTarget & LoginHandoff & LoginConfig & LoginServerState & LoginFormState) {
  const { allowCustomJmapEndpoint, formData, hasServerList, initializeTheme, isAddAccountMode, isDesktopHandoff, jmapEndpoint, liteTokenLoginSupported, loginShowRememberMe, rememberMe, rememberMeEnabled, selectedServer, serverUrl, setLiteTokenLoginSupported, signInWithToken, t } = page;
  useEffect(() => {
    initializeTheme();
  }, [initializeTheme]);

  const probeTarget = hasServerList
    ? selectedServer?.url ?? ""
    : (allowCustomJmapEndpoint ? normalizeServerInput(jmapEndpoint) : serverUrl) || "";
  useEffect(() => {
    if (!IS_LITE || !probeTarget) return;
    let cancelled = false;
    // Debounced: the custom endpoint field fires per keystroke.
    const timer = setTimeout(() => {
      probeLiteTokenLogin(probeTarget).then((supported) => {
        if (!cancelled) setLiteTokenLoginSupported(supported);
      });
    }, 500);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [probeTarget, setLiteTokenLoginSupported]);
  const canRememberSession = rememberMeEnabled && (!IS_LITE || liteTokenLoginSupported !== false);
  // Sign-ins are remembered without asking unless the admin offers the box
  // (LOGIN_SHOW_REMEMBER_ME).
  // Not in the browser the desktop app opened: nothing stays in this browser to remember.
  const showRememberMe = canRememberSession && loginShowRememberMe && !isDesktopHandoff;
  const persistSession = canRememberSession && (!loginShowRememberMe || rememberMe);
  // A provider sign-in follows the box whenever it is shown, the automatic
  // one included (it starts unticked), and is remembered otherwise. Lite
  // keeps the provider's tokens in the browser like any other sign-in.
  const persistProviderSession = IS_LITE ? persistSession : !showRememberMe || rememberMe;

  // Lite on Stalwart: which provider signs the typed account in
  // (lib/auth/lite-oauth.ts). A domain Stalwart delegates to an external
  // OpenID provider has no password to check, so the form turns into the SSO
  // button for it. The answer depends on the domain, so it is kept while the
  // local part is edited, and only asked for once the address is complete
  // (the endpoint is rate limited).
  const [liteOAuthByDomain, setLiteOAuthByDomain] = useState<{ domain: string; discovery: LiteOAuthDiscovery | null } | null>(null);
  const [liteOAuthFailed, setLiteOAuthFailed] = useState(false);
  const liteDomain = LITE_OAUTH_AVAILABLE && !signInWithToken ? completeAddressDomain(formData.username) : "";
  const liteAccount = liteDomain ? formData.username.trim() : "";
  useEffect(() => {
    if (!liteAccount || !probeTarget) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      liteDiscoverOAuth(probeTarget, liteAccount, controller.signal).then((discovery) => {
        if (!controller.signal.aborted) setLiteOAuthByDomain({ domain: completeAddressDomain(liteAccount), discovery });
      });
    }, 600);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [probeTarget, liteAccount]);
  const liteSsoRequired = liteDomain !== "" && liteOAuthByDomain?.domain === liteDomain && liteOAuthByDomain.discovery?.external === true;
  // The admin gave the Application an OAuth client: offer SSO next to the form.
  const liteSsoOffered = LITE_OAUTH_AVAILABLE && !liteSsoRequired && getLiteInjectedClientId() !== "";

  // The tab says what the page is for, not only whose it is (WCAG 2.4.2).
  // With or without a server set up: a page that came here from the mail view
  // would otherwise keep that view's title ("Mail - Bulwark").
  useDocumentTitle(isAddAccountMode ? t("add_account_title") : t("sign_in"), { showAccount: false });
  return { probeTarget, canRememberSession, showRememberMe, persistSession, persistProviderSession, liteOAuthByDomain, setLiteOAuthByDomain, liteOAuthFailed, setLiteOAuthFailed, liteDomain, liteAccount, liteSsoRequired, liteSsoOffered };
}

export type LoginLiteProbes = ReturnType<typeof useLoginLiteProbes>;
