"use client";

import { liteDiscoverOAuth, getLiteOAuthRedirectUri, saveLiteOAuthFlow } from "@/lib/auth/lite-oauth";
import { IS_LITE_STALWART } from "@/lib/lite";
import { newPkceFlow, authorizationRequest, addSignInPrompt } from "@/lib/oauth/authorization-request";
import { getLiteClientId } from "@/lib/auth/lite-tokens";
import { parkClientOAuthFlow, parkSignInTarget } from "@/lib/auth/parked-sign-in";
import { useAccountStore } from "@/stores/account-store";
import { freshLoginRequired } from "@/lib/app-lock/sign-out";
import { type PublicJmapServerEntry } from "@/lib/admin/jmap-servers";
import { jmapServerAllowedByDesktopPolicy } from "@/lib/desktop/policy";
import { webAppHandoffNeeded } from "@/lib/auth/web-app-handoff-client";
import { apiFetch, getPathPrefix } from "@/lib/browser-navigation";
import { type OAuthMetadata } from "@/lib/oauth/discovery";
import { normalizeOauthResource, addOauthResource } from "@/lib/oauth/resource";
import { withProviderDataScopes, DEFAULT_OAUTH_SCOPES } from "@/lib/oauth/scopes";
import { loginHintFrom } from "@/lib/auth/login-hint";
import type { LoginPage } from "./use-login-page";

/** Leaving for a provider: Lite's own PKCE flow, or this server's provider (or a listed server's own client). */
export function createLoginProviderActions(page: LoginPage) {
  const { allowCustomJmapEndpoint, configuredServerUrl, customServer, desktopPolicy, effectiveOauthClientId, formData, handleOAuthLoginRef, inputRef, isAddAccountMode, isMobileHandoff, oauthMetadata, oauthResource, oauthScopes, params, persistProviderSession, persistSession, probeTarget, reauthenticateAccount, selectedServer, setDesktopPolicyNotice, setLiteOAuthFailed, setOauthLoading, setSelectedServerId, startLiteOAuthRef, startServerSideSso, tDesktopPolicy } = page;
  // Lite on Stalwart: the redirect flow without a server (lib/auth/lite-oauth.ts).
  // Discovery needs the account, which decides the provider.
  const startLiteOAuth = async (liteServerUrl: string) => {
    const account = formData.username.trim();
    if (!account) {
      inputRef.current?.focus();
      inputRef.current?.reportValidity();
      return;
    }
    setOauthLoading(true);
    setLiteOAuthFailed(false);
    const discovery = await liteDiscoverOAuth(liteServerUrl, account);
    if (!discovery) {
      setLiteOAuthFailed(true);
      setOauthLoading(false);
      return;
    }

    const { verifier, challenge, state } = await newPkceFlow();
    const redirectUri = getLiteOAuthRedirectUri();
    const clientId = getLiteClientId();

    parkClientOAuthFlow({
      codeVerifier: verifier,
      state,
      serverUrl: liteServerUrl,
      addAccount: isAddAccountMode,
      cookieSlot: reauthenticateAccount?.cookieSlot ?? useAccountStore.getState().getNextCookieSlot(),
    });
    parkSignInTarget(reauthenticateAccount?.id);
    saveLiteOAuthFlow({
      tokenEndpoint: discovery.metadata.token_endpoint,
      clientId,
      redirectUri,
      persistent: persistSession,
      revocationEndpoint: discovery.metadata.revocation_endpoint,
    });

    const authUrl = authorizationRequest(discovery.metadata.authorization_endpoint, {
      clientId, redirectUri, scope: discovery.scope, state, challenge,
    });
    addSignInPrompt(authUrl, { loginHint: account, addAccount: isAddAccountMode, freshLogin: freshLoginRequired() });

    window.location.href = authUrl.toString();
  };

  startLiteOAuthRef.current = startLiteOAuth;

  /**
   * Starts OAuth for the selected server, or for `target`: a server in the
   * list with its own OAuth client (a Gmail bridge, say), offered on the page
   * whichever server is selected so that "Sign in with Google" is one tap.
   */
  const handleOAuthLogin = async (target?: PublicJmapServerEntry) => {
    const oauthTarget = reauthenticateAccount?.serverUrl || (target ?? selectedServer)?.url || (allowCustomJmapEndpoint ? customServer || configuredServerUrl : configuredServerUrl);
    if (oauthTarget && !jmapServerAllowedByDesktopPolicy(oauthTarget, desktopPolicy)) {
      setDesktopPolicyNotice(tDesktopPolicy("server_refused"));
      return;
    }
    if (IS_LITE_STALWART && !target) {
      await startLiteOAuth(oauthTarget || probeTarget);
      return;
    }
    const configuredTarget = !oauthTarget || oauthTarget === (target ?? selectedServer)?.url || oauthTarget === configuredServerUrl;
    if (configuredTarget && !isMobileHandoff && webAppHandoffNeeded()) {
      if (target) setSelectedServerId(target.id);
      await startServerSideSso(target?.id);
      return;
    }
    const server = target ?? selectedServer;
    const clientId = target ? target.oauth?.clientId : effectiveOauthClientId;
    let metadata = target ? null : oauthMetadata;
    if (target) {
      setOauthLoading(true);
      setSelectedServerId(target.id);
      try {
        const res = await apiFetch(`/api/auth/oauth/metadata?server_id=${encodeURIComponent(target.id)}`);
        metadata = res.ok ? ((await res.json()) as OAuthMetadata) : null;
      } catch {
        metadata = null;
      }
      if (!metadata) {
        // The target is now the selected server: its discovery runs again and
        // the page shows the usual "discovery failed" notice.
        setOauthLoading(false);
        return;
      }
    }
    if (!metadata || !clientId) return;
    // In mobile-handoff mode the client-side PKCE flow doesn't help us:
    // tokens would land in sessionStorage on the webmail origin and the
    // mobile app couldn't read them. Route through the server-side SSO
    // path instead, which has the mobile-aware /api/auth/sso/complete
    // branch.
    if (isMobileHandoff) {
      await startServerSideSso();
      return;
    }
    setOauthLoading(true);

    const { verifier, challenge, state } = await newPkceFlow();
    const prefix = getPathPrefix(params.locale as string);
    const redirectUri = `${window.location.origin}${prefix}/${params.locale}/auth/callback`;

    // Resolve the JMAP URL to send to the callback. Server-list entries win
    // over the custom-endpoint input, which wins over the global server URL.
    const oauthServerUrl = reauthenticateAccount?.serverUrl || server?.url
      || (allowCustomJmapEndpoint ? customServer || configuredServerUrl : configuredServerUrl);

    // Read back by loginWithOAuth (stores/auth/sign-in.ts) for the code
    // exchange: "Remember me", and the cookie slot the refresh token goes to
    // (the lowest unused one for a new account).
    parkClientOAuthFlow({
      codeVerifier: verifier,
      state,
      serverUrl: oauthServerUrl!,
      serverId: server?.id,
      addAccount: isAddAccountMode,
      remember: persistProviderSession,
      cookieSlot: reauthenticateAccount?.cookieSlot ?? useAccountStore.getState().getNextCookieSlot(),
    });
    parkSignInTarget(reauthenticateAccount?.id);

    // As addOauthResource below: the resource goes to the global provider only.
    const forResource = !server && !!normalizeOauthResource(oauthResource);
    const authUrl = authorizationRequest(metadata.authorization_endpoint, {
      clientId,
      redirectUri,
      scope: withProviderDataScopes(oauthScopes || DEFAULT_OAUTH_SCOPES, metadata.scopes_supported, forResource),
      state,
      challenge,
    });
    // RFC 8707 resource for the global provider only (#1461).
    addOauthResource(authUrl, oauthResource, Boolean(server));
    // OIDC: the provider's page starts with the address already typed here.
    addSignInPrompt(authUrl, { loginHint: loginHintFrom(formData.username), addAccount: isAddAccountMode, freshLogin: freshLoginRequired() });

    window.location.href = authUrl.toString();
  };

  handleOAuthLoginRef.current = handleOAuthLogin;
  return { startLiteOAuth, handleOAuthLogin };
}

export type LoginProviderActions = ReturnType<typeof createLoginProviderActions>;
