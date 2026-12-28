"use client";

import { useAuthStore } from "@/stores/auth-store";
import { TooManyAttemptsError } from "@/stores/auth/login-errors";
import { checkDesktopSignIn, parkDesktopSignIn } from "@/lib/auth/mobile-handoff-client";
import { getPathPrefix, toRouterPath } from "@/lib/browser-navigation";
import { buildMobileHandoffCodeUrl } from "@/lib/auth/mobile-handoff";
import { jmapServerAllowedByDesktopPolicy } from "@/lib/desktop/policy";
import { IS_DESKTOP_BUILD } from "@/lib/desktop/flag";
import { getDesktopBridge, forgetDesktopServer } from "@/lib/desktop/bridge";
import { warmMailView } from "@/hooks/use-prefetch-mail-view";
import { hasRedirectAfterLogin, takeRedirectAfterLogin } from "@/lib/auth/parked-sign-in";
import { endSignInHold } from "@/lib/sign-in-hold";
import { liteDiscoverOAuth } from "@/lib/auth/lite-oauth";
import { IS_LITE_STALWART } from "@/lib/lite";
import type { LoginSuggestionActions } from "./login-suggestion-actions";
import type { LoginProviderActions } from "./login-provider-actions";
import type { LoginPage } from "./use-login-page";

/** The form's submit (password, token, the desktop app's hand-off), and the dev and demo sign-ins. */
export function createLoginSubmitActions(page: LoginPage & LoginSuggestionActions & LoginProviderActions) {
  const { accessToken, allowCustomJmapEndpoint, customServerMode, desktopPolicy, formData, isDesktopHandoff, isMobileHandoff, jmapEndpoint, login, loginDemo, loginWithToken, mobileChallenge, mobileHandoffPayloadRef, mobileRedirectUri, mobileState, offerMobileHandoff, params, persistSession, reauthenticateAccount, rememberMeEnabled, resolveCustomServer, router, saveUsername, selectedServer, serverUrl, setDemoLoading, setDesktopNotice, setDesktopPolicyNotice, setHandoffError, setPendingHandoff, signInWithToken, startLiteOAuth, tDesktop, tDesktopPolicy, totpCode } = page;
  // The desktop app opened this page in the user's browser. Nothing leaves this page until
  // the user says yes: the password is only checked, and a two-factor code can't be, as it
  // works once. This browser gets no session of its own out of any of it.
  const submitToDesktopApp = async (effectiveServerUrl: string) => {
    const failed = ({ error, retryAfter = null }: { error: string; retryAfter?: string | null }) => {
      useAuthStore.setState({
        isLoading: false,
        error: ["invalid_credentials", "totp_required", "server_too_old", "too_many_attempts"].includes(error) ? error : "server_error",
        signInRetryAt: new TooManyAttemptsError(retryAfter).retryAt,
      });
    };
    const { username, password } = formData;
    const totp = totpCode || undefined;
    useAuthStore.setState({ isLoading: true, error: null });
    setHandoffError(null);
    setDesktopNotice(null);
    if (!totp) {
      const checked = await checkDesktopSignIn({ serverUrl: effectiveServerUrl, serverId: selectedServer?.id, username, password });
      if ("error" in checked) {
        failed(checked);
        return;
      }
    }
    useAuthStore.setState({ isLoading: false });
    const prefix = getPathPrefix(params.locale as string);
    setPendingHandoff({
      url: null,
      resolveUrl: async () => {
        const parked = await parkDesktopSignIn({
          challenge: mobileChallenge,
          state: mobileState,
          serverUrl: effectiveServerUrl,
          serverId: selectedServer?.id,
          username,
          password,
          totp,
          redirectUri: `${window.location.origin}${prefix}/${params.locale}/auth/callback`,
        });
        if ("error" in parked) {
          failed(parked);
          return null;
        }
        return buildMobileHandoffCodeUrl(mobileRedirectUri, parked.code, mobileState);
      },
      username,
    });
  };

  const submitSignIn = async ({ asNewAccount = false } = {}) => {
    const target = reauthenticateAccount && !asNewAccount ? [reauthenticateAccount.id] as const : [];
    // Server-list entries always win - `allowCustomJmapEndpoint` is only honored
    // when the admin hasn't configured a server list.
    let effectiveServerUrl = reauthenticateAccount?.serverUrl || selectedServer?.url
      || (allowCustomJmapEndpoint ? jmapEndpoint : serverUrl);
    if (customServerMode) {
      const resolved = await resolveCustomServer();
      if (!resolved) return;
      effectiveServerUrl = resolved;
    }
    if (isDesktopHandoff) {
      await submitToDesktopApp(effectiveServerUrl);
      return;
    }
    // The device's OS policy, also on an instance: nothing is sent to a server it refuses.
    setDesktopPolicyNotice(null);
    if (!jmapServerAllowedByDesktopPolicy(effectiveServerUrl, desktopPolicy)) {
      setDesktopPolicyNotice(tDesktopPolicy("server_refused"));
      return;
    }
    // A LAN or plain http server gets a native prompt first, and the app can
    // reach it from then on. Without a yes, nothing is sent there.
    if (IS_DESKTOP_BUILD) {
      setDesktopNotice(null);
      const prepared = await getDesktopBridge()?.servers?.prepare(effectiveServerUrl);
      if (prepared && !prepared.ok) {
        if (prepared.reason === "policy") setDesktopPolicyNotice(tDesktopPolicy("server_refused"));
        else setDesktopNotice(prepared.reason === "invalid" ? tDesktop("server_invalid") : tDesktop("server_declined"));
        return;
      }
    }
    // The mail view's code runs while the server checks the sign-in.
    if (!isMobileHandoff) warmMailView();
    // A link that brought the user here opens next (a message draws the
    // reader): the rest of the catalog comes now (lib/sign-in-hold.ts).
    if (hasRedirectAfterLogin()) endSignInHold();
    if (signInWithToken) {
      if (await loginWithToken(effectiveServerUrl, accessToken, persistSession, ...target)) {
        router.push('/');
      } else if (IS_DESKTOP_BUILD) {
        forgetDesktopServer(effectiveServerUrl, 'failed');
      }
      return;
    }
    // Lite on Stalwart: an account whose domain signs in at an external
    // provider has no password Stalwart could check. Asked again here (cached)
    // because Enter can beat the debounced lookup; a name without a domain is
    // always Stalwart's own.
    if (IS_LITE_STALWART && formData.username.includes("@")) {
      const discovery = await liteDiscoverOAuth(effectiveServerUrl, formData.username);
      if (discovery?.external) {
        await startLiteOAuth(effectiveServerUrl);
        return;
      }
    }
    // Capture before login() so the isAuthenticated effect can build the
    // deep-link fragment with values the user actually typed (formData may
    // be cleared by the auth store on success).
    if (isMobileHandoff) {
      mobileHandoffPayloadRef.current = {
        server_url: effectiveServerUrl,
        username: formData.username,
        password: formData.password,
      };
    }
    const success = await login(
      effectiveServerUrl,
      formData.username,
      formData.password,
      totpCode || undefined,
      // Only persist credentials when the server actually supports it
      // (a SESSION_SECRET is configured). Prevents a broken cookie write
      // when the remember-me feature is disabled server-side.
      persistSession,
      ...target
    );

    if (success) {
      // Suggested again on this browser only when the user did not decline
      // being remembered: on a shared computer the next person sees the list.
      if (!rememberMeEnabled || persistSession) saveUsername(formData.username);
      if (isMobileHandoff) {
        // Usually the isAuthenticated effect has offered the hand-off by
        // now. A browser that was already signed in doesn't flip
        // isAuthenticated, so offer it here (a no-op once taken). Don't push
        // to / - that would race the deep link.
        offerMobileHandoff();
        return;
      }
      router.push('/');
    } else if (isMobileHandoff) {
      // Stale payload should never feed into a later retry's redirect.
      mobileHandoffPayloadRef.current = null;
    } else if (IS_DESKTOP_BUILD) {
      forgetDesktopServer(effectiveServerUrl, 'failed');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitSignIn();
  };

  /** What was typed for an account that waits for a sign-in belongs to another one. */
  const signInAsNewAccount = () => submitSignIn({ asNewAccount: true });

  const handleDevLogin = async () => {
    // Remember the session when the server supports it so dev reloads restore
    // through the same cookie path production remember-me/OAuth users take,
    // instead of bouncing to the login page.
    const success = await login(serverUrl, "dev@localhost", "dev", undefined, rememberMeEnabled);
    if (success) router.push(toRouterPath(takeRedirectAfterLogin('/')));
  };

  const handleDemoLogin = async () => {
    setDemoLoading(true);
    const success = await loginDemo();
    if (success) {
      router.push('/');
    }
    setDemoLoading(false);
  };
  return { handleSubmit, signInAsNewAccount, handleDevLogin, handleDemoLogin };
}
