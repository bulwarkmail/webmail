"use client";

import { IS_LITE } from "@/lib/lite";
import { mobileCodeChallenge, desktopHandoffTarget, mobileHandoffTarget } from "@/lib/auth/mobile-handoff";
import { useConfig } from "@/hooks/use-config";
import { IS_DESKTOP_BUILD } from "@/lib/desktop/flag";
import { useState, useEffect } from "react";
import { type PendingWebAppSignIn, webAppHandoffNeeded, readWebAppSignIn } from "@/lib/auth/web-app-handoff-client";
import { usePrefetchMailView } from "@/hooks/use-prefetch-mail-view";
import type { LoginTarget } from "./use-login-target";

/** A sign-in for the mobile or desktop app, or for the home screen app: the target the link names, and what waits to be handed over. */
export function useLoginHandoff(page: LoginTarget) {
  const { searchParams } = page;
  // When the mobile app launches the webmail in a browser tab it tacks on
  // these params. We grab them once at mount and stash them in a ref so any
  // login path that completes (password or OAuth) can hand control back to
  // the app instead of routing into /mail.
  // Only the app's own callback link is a handoff target, and nothing is
  // handed over before the user confirms it (lib/auth/mobile-handoff.ts).
  const rawMobileState = searchParams.get("mobile_state") ?? "";
  // App builds that send a PKCE challenge get a one-time code in the link
  // instead of the sign-in (bulwarkmail.org/docs/development/mobile-handoff). A malformed challenge
  // makes this no hand-off at all: falling back to the fragment would put
  // the password in the link the app asked to keep it out of. Lite has no
  // server to park the sign-in on and keeps handing over in the fragment.
  const rawMobileCodeChallenge = IS_LITE ? "" : searchParams.get("mobile_code_challenge") ?? "";
  const mobileChallenge = mobileCodeChallenge(rawMobileCodeChallenge);
  // The desktop app's loopback listener is the other target, only ever with a code and a
  // state, and the desktop build itself has no hand-off routes (lib/desktop/blocked-routes.ts).
  const { desktopBrowserSignIn: desktopSignInEnabled } = useConfig();
  const desktopTarget = !IS_DESKTOP_BUILD && desktopSignInEnabled && mobileChallenge && rawMobileState
    ? desktopHandoffTarget(searchParams.get("mobile_redirect_uri"))
    : "";
  const isDesktopHandoff = Boolean(desktopTarget);
  const mobileRedirectUri = desktopTarget || (rawMobileCodeChallenge && !mobileChallenge
    ? ""
    : mobileHandoffTarget(searchParams.get("mobile_redirect_uri")));
  const mobileState = mobileRedirectUri ? rawMobileState : "";
  const isMobileHandoff = Boolean(mobileRedirectUri);
  const [pendingHandoff, setPendingHandoff] = useState<{
    url: string | null;
    resolveUrl?: () => Promise<string | null>;
    username: string;
  } | null>(null);
  const [webAppPending, setWebAppPending] = useState<PendingWebAppSignIn | null>(null);
  useEffect(() => {
    if (!isMobileHandoff && webAppHandoffNeeded()) setWebAppPending(readWebAppSignIn());
  }, [isMobileHandoff]);
  // Parking the sign-in for the app or starting the provider sign-in on the server failed.
  const [handoffError, setHandoffError] = useState<string | null>(null);
  usePrefetchMailView(!isMobileHandoff);
  return { rawMobileState, rawMobileCodeChallenge, mobileChallenge, desktopSignInEnabled, desktopTarget, isDesktopHandoff, mobileRedirectUri, mobileState, isMobileHandoff, pendingHandoff, setPendingHandoff, webAppPending, setWebAppPending, handoffError, setHandoffError };
}

export type LoginHandoff = ReturnType<typeof useLoginHandoff>;
