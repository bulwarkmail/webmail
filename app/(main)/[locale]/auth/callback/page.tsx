"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useAuthStore } from "@/stores/auth-store";
import { useTooManyAttemptsText } from "@/hooks/use-too-many-attempts-text";
import { getPathPrefix, toRouterPath } from "@/lib/browser-navigation";
import { buildSettingsPath } from "@/lib/deep-links";
import { getLiteOAuthRedirectUri } from "@/lib/auth/lite-oauth";
import { clearClientOAuthFlow, parkSignInTarget, readClientOAuthFlow, readClientOAuthState, readMobileHandoff, takePairReauthResume, takeRedirectAfterLogin } from "@/lib/auth/parked-sign-in";
import { IS_LITE, IS_LITE_STALWART } from "@/lib/lite";
import { AlertCircle } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { useParams } from "next/navigation";
import { desktopHandoffDeclineUrl, desktopHandoffPort, handoffTarget } from "@/lib/auth/mobile-handoff";
import { discardDesktopSignIn } from "@/lib/auth/mobile-handoff-client";
import { MobileHandoffConsent } from "@/components/auth/mobile-handoff-consent";
import { MailSkeleton } from "@/components/boot-skeleton/mail-skeleton";
import { WebAppCodeDisplay } from "@/components/auth/web-app-code-display";
import { clearWebAppSignIn, isWebAppState, readWebAppSignIn } from "@/lib/auth/web-app-handoff-client";
import { useSkeletonLabels } from "@/components/boot-skeleton/use-skeleton-labels";
import { confirmPairReauth, mobileHandoffFrom, redeemWebAppCode, type PendingHandoff } from "./_server-answers";

/** Failures whose text is among the sign-in page's errors. */
const NAMED_REASONS = ["server_too_old", "other_account", "name_in_use", "not_waiting", "account_limit", "store_not_cleared", "browser_storage_full"];

function OAuthCallbackInner() {
  const router = useRouter();
  const params = useParams();
  const searchParams = useSearchParams();
  const t = useTranslations("login");
  const { labels } = useSkeletonLabels();
  const { loginWithOAuth, loginWithServerSso, loginWithWebAppHandoff } = useAuthStore();
  const [error, setError] = useState<string | null>(null);
  // A sign-in the store refused: some reasons it can name, anything else is
  // a failed exchange.
  const signInFailed = () => {
    const reason = useAuthStore.getState().error;
    setError(reason === "too_many_attempts" || (reason && NAMED_REASONS.includes(reason)) ? reason : "token_exchange_failed");
  };
  const tooManyText = useTooManyAttemptsText();
  const [webAppCode, setWebAppCode] = useState<string | null>(null);
  // A sign-in started for the mobile app, waiting for the user to confirm
  // the handoff (lib/auth/mobile-handoff.ts).
  const [pendingHandoff, setPendingHandoff] = useState<PendingHandoff | null>(null);
  // Unanswered, and the tab goes: the tokens the server parked go too. A yes has left this
  // to the app, and "Not now" has already said.
  const desktopPending = pendingHandoff?.desktop;
  const desktopAnswered = useRef(false);
  useEffect(() => {
    if (!desktopPending) return;
    const leave = () => {
      if (!desktopAnswered.current) discardDesktopSignIn(desktopPending.code);
    };
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, [desktopPending]);
  // The authorization code is single-use. React's development double effect
  // ran this twice: the second pass no longer saw the pairing re-auth flag
  // (the first had removed it) and spent the code on the login flow instead.
  const handledRef = useRef(false);

  useEffect(() => {
    if (handledRef.current) return;
    handledRef.current = true;
    const code = searchParams.get("code");
    const state = searchParams.get("state");
    const errorParam = searchParams.get("error");
    // RFC 9207: the issuer that answered, passed on so the server can refuse a
    // code from another one than the sign-in was sent to.
    const iss = searchParams.get("iss");

    // An authorization answer names each of these once (RFC 6749 section
    // 4.1.2, RFC 9207); an address that repeats one is not taken.
    if (["code", "state", "iss"].some((name) => searchParams.getAll(name).length > 1)) {
      setError("token_exchange_failed");
      return;
    }

    if (errorParam) {
      setError(errorParam === "access_denied" ? "access_denied" : "token_exchange_failed");
      return;
    }

    if (!code) {
      setError("missing_params");
      return;
    }

    // Step-up re-auth for device pairing: the QR generator sent the user here
    // via prompt=login. Don't create a login session — just confirm the fresh
    // auth (sets the short-lived pairing proof cookie) and bounce back to the
    // Security settings, where the QR generation auto-resumes.
    // The flag holds the state the step-up started with; one left behind by an
    // abandoned round trip is dropped here instead of capturing this login.
    if (takePairReauthResume(state) && state) {
      void confirmPairReauth({ code, state, iss }).then((confirmed) => {
        if (!confirmed) {
          setError("token_exchange_failed");
          return;
        }
        // Land back on the Security tab. The tab is part of the URL now
        // (#733), so the redirect target says where it is going.
        const prefix = getPathPrefix(params.locale as string);
        router.push(toRouterPath(
          `${prefix}/${params.locale}${buildSettingsPath("security")}`,
        ));
      });
      return;
    }

    if (isWebAppState(state)) {
      (async () => {
        try {
          const webAppCode = await redeemWebAppCode({ code, state, iss });
          if (!webAppCode) {
            setError("token_exchange_failed");
            return;
          }
          const waiting = readWebAppSignIn();
          if (waiting?.state !== state) {
            setWebAppCode(webAppCode);
            return;
          }
          if (waiting.accountId) parkSignInTarget(waiting.accountId);
          const outcome = await loginWithWebAppHandoff(state, webAppCode, waiting.verifier);
          clearWebAppSignIn();
          if (outcome.kind !== "ok") {
            signInFailed();
            return;
          }
          router.replace(toRouterPath(takeRedirectAfterLogin(`${getPathPrefix(params.locale as string)}/${params.locale}`)));
        } catch {
          setError("token_exchange_failed");
        }
      })();
      return;
    }

    const savedState = readClientOAuthState();

    // Back from the app lands here again, with the code the sign-in already
    // spent. Lite has no server-side flow to try it with: while that sign-in
    // is on, go on to the app instead of saying the sign-in did not work.
    if (!savedState && IS_LITE && useAuthStore.getState().isAuthenticated) {
      router.replace(toRouterPath(`${getPathPrefix(params.locale as string)}/${params.locale}`));
      return;
    }

    if (savedState) {
      // Classic flow - sessionStorage has the PKCE state (same-tab OAuth)
      if (!state || state !== savedState) {
        setError("invalid_state");
        return;
      }

      const { codeVerifier, serverUrl, serverId } = readClientOAuthFlow();

      if (!codeVerifier || !serverUrl) {
        setError("missing_params");
        return;
      }

      const prefix = getPathPrefix(params.locale as string);
      // Lite on Stalwart registers one locale-free URI (lib/auth/lite-oauth.ts);
      // the entry document brought us here from it.
      const redirectUri = IS_LITE_STALWART
        ? getLiteOAuthRedirectUri()
        : `${window.location.origin}${prefix}/${params.locale}/auth/callback`;

      loginWithOAuth(serverUrl, code, codeVerifier, redirectUri, serverId, iss ?? undefined)
        .then((success) => {
          if (success) {
            clearClientOAuthFlow();
            // The code is spent: the callback address leaves the history, so
            // Back does not come here to try it again.
            router.replace(toRouterPath(takeRedirectAfterLogin(`${prefix}/${params.locale}`)));
          } else {
            signInFailed();
          }
        })
        .catch(() => {
          setError("token_exchange_failed");
        });
    } else if (state) {
      // Server-side SSO flow - state was stored in encrypted httpOnly cookie.
      // Branch on mobile handoff first: the login page left a marker in
      // sessionStorage if it kicked this OAuth dance off for the mobile app.
      const parked = readMobileHandoff();
      const mobileRedirectUri = handoffTarget(parked.redirectUri);

      if (mobileRedirectUri) {
        void mobileHandoffFrom({ code, state, iss }, mobileRedirectUri, parked.state, () => {
          desktopAnswered.current = true;
        }).then((pending) => {
          if (pending) setPendingHandoff(pending);
          else setError("token_exchange_failed");
        });
        return;
      }

      const ssoPrefix = getPathPrefix(params.locale as string);
      loginWithServerSso(code, state, iss ?? undefined)
        .then((success) => {
          if (success) {
            router.replace(toRouterPath(takeRedirectAfterLogin(`${ssoPrefix}/${params.locale}`)));
          } else {
            signInFailed();
          }
        })
        .catch(() => {
          setError("token_exchange_failed");
        });
    } else {
      setError("invalid_state");
    }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (webAppCode) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-background via-background to-muted/20">
        <WebAppCodeDisplay code={webAppCode} />
      </div>
    );
  }

  if (pendingHandoff) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-background via-background to-muted/20">
        <MobileHandoffConsent
          url={pendingHandoff.url}
          resolveUrl={pendingHandoff.resolveUrl ?? null}
          username={pendingHandoff.username}
          desktopPort={pendingHandoff.desktop ? desktopHandoffPort(pendingHandoff.desktop.target) : undefined}
          onError={() => {
            setPendingHandoff(null);
            setError("token_exchange_failed");
          }}
          onCancel={() => {
            const desktop = pendingHandoff.desktop;
            setPendingHandoff(null);
            if (desktop) {
              // Ends the flow here and at the app. A plain login page from here would be a way
              // to get a browser session nobody asked for.
              desktopAnswered.current = true;
              discardDesktopSignIn(desktop.code);
              window.location.replace(desktopHandoffDeclineUrl(desktop.target, desktop.state));
              return;
            }
            router.push(toRouterPath(`${getPathPrefix(params.locale as string)}/${params.locale}/login`));
          }}
        />
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-background via-background to-muted/20">
        <div className="w-full max-w-sm mx-auto px-4 text-center">
          <div className="inline-flex items-center justify-center w-20 h-20 rounded-2xl bg-red-500/10 mb-6">
            <AlertCircle className="w-10 h-10 text-red-500" />
          </div>
          <h1 className="text-xl font-medium text-foreground mb-2">
            {t("oauth_error.title")}
          </h1>
          <p className="text-muted-foreground text-sm mb-6">
            {NAMED_REASONS.includes(error) ? t(`error.${error}`) : error === "too_many_attempts" ? tooManyText(useAuthStore.getState().signInRetryAt) : t(`oauth_error.${error}`)}
          </p>
          <Button
            variant="outline"
            onClick={() => router.push(toRouterPath(`${getPathPrefix(params.locale as string)}/${params.locale}/login`))}
          >
            {t("oauth_error.back_to_login")}
          </Button>
        </div>
      </div>
    );
  }

  // A finished sign-in lands in the mailbox (or the page saved before it),
  // so the mail page's skeleton: it stays in place while the app loads there.
  return <MailSkeleton label={t("oauth_completing")} labels={labels} />;
}

export default function OAuthCallbackPage() {
  const t = useTranslations("login");
  const { labels } = useSkeletonLabels();
  return (
    <Suspense fallback={<MailSkeleton label={t("oauth_completing")} labels={labels} />}>
      <OAuthCallbackInner />
    </Suspense>
  );
}
