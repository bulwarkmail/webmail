"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAuthStore } from "@/stores/auth-store";
import { redirectToLogin, saveRedirectAfterLogin } from "@/stores/auth/login-redirect";

function goToLogin(): void {
  saveRedirectAfterLogin();
  redirectToLogin();
}

/**
 * The sign-in check of an app page. On mount it restores the stored
 * session, unless one is already up: navigating between pages must not run
 * checkAuth again, whose transient `{ client: null, isLoading: true }` reset
 * flashed the spinner on every visit. Once the check is done and nobody is
 * signed in, `onSignedOut` runs (by default: remember the page, go to the
 * login). Returns whether the first check is done.
 */
export function useAuthGate(onSignedOut: () => void = goToLogin): boolean {
  const checkAuth = useAuthStore((s) => s.checkAuth);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const authLoading = useAuthStore((s) => s.isLoading);
  const [initialCheckDone, setInitialCheckDone] = useState(
    () => useAuthStore.getState().isAuthenticated && !!useAuthStore.getState().client,
  );
  const onSignedOutRef = useRef(onSignedOut);
  useLayoutEffect(() => {
    onSignedOutRef.current = onSignedOut;
  });

  useEffect(() => {
    const state = useAuthStore.getState();
    if (state.isAuthenticated && state.client) {
      setInitialCheckDone(true);
      return;
    }
    checkAuth().finally(() => {
      setInitialCheckDone(true);
    });
  }, [checkAuth]);

  useEffect(() => {
    if (initialCheckDone && !isAuthenticated && !authLoading) onSignedOutRef.current();
  }, [initialCheckDone, isAuthenticated, authLoading]);

  return initialCheckDone;
}
