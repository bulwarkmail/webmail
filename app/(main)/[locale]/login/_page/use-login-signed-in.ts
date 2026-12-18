"use client";

import { useCallback, useEffect } from "react";
import { requestMobileHandoffCodeUrl } from "@/lib/auth/mobile-handoff-client";
import { buildMobileHandoffUrl, signedInLoginAction } from "@/lib/auth/mobile-handoff";
import { useAccountStore } from "@/stores/account-store";
import { useAuthStore } from "@/stores/auth-store";
import { endSignInHold } from "@/lib/sign-in-hold";
import { expectMailContent, isMailPath } from "@/lib/plugin-sandbox/start-gate";
import { toRouterPath } from "@/lib/browser-navigation";
import { takeRedirectAfterLogin } from "@/lib/auth/parked-sign-in";
import type { LoginShell } from "./use-login-shell";
import type { LoginTarget } from "./use-login-target";
import type { LoginHandoff } from "./use-login-handoff";
import type { LoginConfig } from "./use-login-config";
import type { LoginServerState } from "./use-login-server-state";
import type { LoginFormState } from "./use-login-form-state";

/** Once the browser is signed in: the hand-off to the app, the mailbox or the page the user came from, or the account a link names. */
export function useLoginSignedIn(page: LoginShell & LoginTarget & LoginHandoff & LoginConfig & LoginServerState & LoginFormState) {
  const { clearError, formData, isAddAccountMode, isAuthenticated, isMobileHandoff, loginHint, mobileChallenge, mobileHandoffPayloadRef, mobileRedirectUri, mobileState, router, setHandoffError, setPendingHandoff } = page;
  // Mobile handoff: hand the verified credentials back to the mobile app
  // instead of opening the mailbox. handleSubmit captured the values needed
  // for the fragment. Runs once per sign-in: whichever of the effect below
  // and handleSubmit gets here first takes the payload.
  const offerMobileHandoff = useCallback(() => {
    const payload = mobileHandoffPayloadRef.current;
    if (!payload) return;
    mobileHandoffPayloadRef.current = null;
    setHandoffError(null);
    if (mobileChallenge) {
      // The app gets a one-time code: on confirmation the sign-in is parked
      // on the server, and its 60 seconds start then.
      setPendingHandoff({
        url: null,
        resolveUrl: () => requestMobileHandoffCodeUrl({
          target: mobileRedirectUri,
          challenge: mobileChallenge,
          state: mobileState,
          payload,
        }),
        username: payload.username,
      });
      return;
    }
    // Shown to the user first; the navigation happens on their confirmation.
    setPendingHandoff({
      url: buildMobileHandoffUrl(mobileRedirectUri, { flow: "password", ...payload, state: mobileState }),
      username: payload.username,
    });
  }, [mobileRedirectUri, mobileState, mobileChallenge, mobileHandoffPayloadRef, setHandoffError, setPendingHandoff]);

  useEffect(() => {
    if (!isAuthenticated) return;
    const action = signedInLoginAction({
      isMobileHandoff,
      isAddAccountMode,
      hasHandoffPayload: mobileHandoffPayloadRef.current !== null,
    });
    if (action === "handoff") {
      // The password path completes here once the auth store flips
      // isAuthenticated.
      offerMobileHandoff();
      return;
    }
    // A browser that was already signed in keeps the form: the app needs a
    // sign-in of its own, and the mailbox would strand the user in the app's
    // sign-in sheet. handleSubmit offers the hand-off after they sign in
    // (isAuthenticated stays true, so this effect doesn't run again).
    // The first screen's address after File > Change connection…: open that account if
    // it's here, else the form to add it with the address filled in (desktop-p3-2).
    if (action === "mailbox" && loginHint && !isAddAccountMode) {
      const wanted = loginHint.toLowerCase();
      const accounts = useAccountStore.getState().accounts;
      const match = accounts.find((a) => a.email?.toLowerCase() === wanted || a.username.toLowerCase() === wanted);
      if (!match) {
        router.replace(`/login?mode=add-account&login_hint=${encodeURIComponent(loginHint)}`);
        return;
      }
      if (match.id !== useAuthStore.getState().activeAccountId) void useAuthStore.getState().switchAccount(match.id);
      expectMailContent();
      endSignInHold();
      router.push('/');
      return;
    }
    if (action === "mailbox") {
      // The page is about to go: nothing the app behind it needs waits now.
      const dest = toRouterPath(takeRedirectAfterLogin('/'));
      if (isMailPath(dest)) expectMailContent();
      endSignInHold();
      router.push(dest);
    }
  }, [isAuthenticated, router, isAddAccountMode, isMobileHandoff, offerMobileHandoff, loginHint, mobileHandoffPayloadRef]);

  useEffect(() => {
    clearError();
    setHandoffError(null);
  }, [formData, clearError, setHandoffError]);
  return { offerMobileHandoff };
}
