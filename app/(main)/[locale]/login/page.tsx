"use client";

import { Suspense } from "react";
import { useTranslations } from "next-intl";
import { LoginSkeleton } from "@/components/boot-skeleton/login-skeleton";
import { LoginFrame } from "@/components/auth/login-frame";
import { LoginWelcome } from "@/components/auth/login-welcome";
import { AlertCircle, Loader2, LogIn } from "@/components/icons";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/button";
import { WebAppCodeEntry } from "@/components/auth/web-app-code-entry";
import { cancelLiteLogin } from "@/lib/auth/lite-tokens";
import { parkSignInTarget } from "@/lib/auth/parked-sign-in";
import { useAuthStore } from "@/stores/auth-store";
import { clearWebAppSignIn } from "@/lib/auth/web-app-handoff-client";
import { withBasePath } from "@/lib/browser-navigation";
import { MobileHandoffConsent } from "@/components/auth/mobile-handoff-consent";
import { desktopHandoffPort, desktopHandoffDeclineUrl } from "@/lib/auth/mobile-handoff";
import { IS_DESKTOP_BUILD } from "@/lib/desktop/flag";
import { askAndChangeConnection } from "@/lib/desktop/change-connection";
import { useLoginPage } from "./_page/use-login-page";
import { useLoginCancelOffered } from "./_page/use-login-cancel";
import { createLoginActions } from "./_page/login-actions";
import { LoginCornerControls, LoginFooter, loginHasFooter } from "./_page/login-chrome";
import { DesktopHandoffBanner } from "./_page/login-options";
import { DemoLoginPage } from "./_page/demo-login";
import { LoginNotices } from "./_page/login-notices";
import { PendingAccounts } from "./_page/pending-accounts";
import { LoginSsoCard } from "./_page/login-sso-card";
import { LoginPasswordForm } from "./_page/login-password-form";

function LoginPageContent() {
  const page = useLoginPage();
  const cancelOffered = useLoginCancelOffered();
  const { allowCustomJmapEndpoint, appName, autoSsoTriggered, configError, configLoading, customServerMode, demoMode, desktopTarget, devMode, hasLogoSize, hydrating, isAddAccountMode, isDesktopHandoff, isLoading, loginLogoDarkUrl, loginLogoLightUrl, loginLogoStyle, loginShowHeading, loginShowSubtitle, loginWelcomeText, loginWelcomeTitle, mobileState, oauthOnly, orgLinkOffered, passwordFallbackMode, pendingHandoff, resolvedTheme, router, serverUrl, setHandoffError, setPendingHandoff, setWebAppPending, t, tCommonP3, tP3, webAppPending } = page;
  if (configLoading || hydrating) {
    return <LoginSkeleton label={t("loading")} />;
  }

  if (configError) {
    return (
      <LoginFrame cardClassName="p-8 text-center">
        <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-red-500/10 mb-5">
          <AlertCircle className="w-8 h-8 text-red-500" />
        </div>
        <h1 className="text-xl font-semibold text-foreground mb-2">{t("config_error.title")}</h1>
        <p className="text-muted-foreground text-sm leading-relaxed">
          {t("config_error.fetch_failed")}
        </p>
      </LoginFrame>
    );
  }

  if (!serverUrl && !demoMode && !allowCustomJmapEndpoint) {
    return (
      <LoginFrame cardClassName="p-8 text-center">
        <div className="inline-flex items-center justify-center w-16 h-16 rounded-full bg-red-500/10 mb-5">
          <AlertCircle className="w-8 h-8 text-red-500" />
        </div>
        <h1 className="text-xl font-semibold text-foreground mb-2">{t("config_error.title")}</h1>
        <p className="text-muted-foreground text-sm leading-relaxed">
          {t("config_error.server_not_configured")}
        </p>
      </LoginFrame>
    );
  }

  const actions = createLoginActions(page);
  const { handleDevLogin } = actions;
  // "Webmail" is the default name, not a brand: the heading then says what the page is for.
  const brandedAppName = appName && appName !== "Webmail" ? appName : "";

  if (webAppPending) {
    const waiting = webAppPending;
    return (
      <LoginFrame before={<LoginCornerControls page={page} />} footer={<LoginFooter page={page} />} footerNarrowOnly={!loginHasFooter(page)}>
        <WebAppCodeEntry
          onSubmit={async (code) => {
            if (waiting.accountId) parkSignInTarget(waiting.accountId);
            const outcome = await useAuthStore.getState().loginWithWebAppHandoff(waiting.state, code, waiting.verifier);
            if (outcome.kind === "ok" || outcome.kind === "expired") clearWebAppSignIn();
            if (outcome.kind === "ok") {
              setWebAppPending(null);
              if (isAddAccountMode) router.push('/');
            }
            return outcome;
          }}
          onCancel={() => {
            clearWebAppSignIn();
            autoSsoTriggered.current = true;
            setWebAppPending(null);
          }}
        />
      </LoginFrame>
    );
  }

  // Demo-only mode: show only a large demo login button
  if (demoMode && !isAddAccountMode) {
    return <DemoLoginPage page={page} actions={actions} />;
  }

  return (
    <LoginFrame
      before={
        <>
          <MobileHandoffConsent
            url={pendingHandoff?.url ?? null}
            resolveUrl={pendingHandoff?.resolveUrl ?? null}
            username={pendingHandoff?.username ?? ""}
            desktopPort={isDesktopHandoff ? desktopHandoffPort(desktopTarget) : undefined}
            onCancel={() => {
              setPendingHandoff(null);
              // Ends the flow at the app, which isn't left waiting. Nothing was parked.
              if (isDesktopHandoff) window.location.replace(desktopHandoffDeclineUrl(desktopTarget, mobileState));
              else router.push('/');
            }}
            onError={() => {
              setPendingHandoff(null);
              // The desktop's answer has said what went wrong, on the form.
              if (!isDesktopHandoff) setHandoffError("server_error");
            }}
          />
          <LoginCornerControls page={page} />
        </>
      }
      footer={<LoginFooter page={page} />}
      footerNarrowOnly={!loginHasFooter(page)}
      side={!isAddAccountMode && <LoginWelcome place="side" title={loginWelcomeTitle} text={loginWelcomeText} />}
    >
        {/* Header section with logo */}
        <div className="px-8 pt-10 pb-6 text-center">
          <div className={cn("inline-flex items-center justify-center mb-5", !hasLogoSize && "w-16 h-16")}>
            <img
              src={withBasePath(resolvedTheme === 'dark' ? loginLogoDarkUrl : loginLogoLightUrl)}
              alt={appName}
              className={cn("object-contain", !hasLogoSize && "max-w-16 max-h-16")}
              style={loginLogoStyle}
            />
          </div>
          {(loginShowHeading || isAddAccountMode) && (
            <h1 className="text-2xl font-semibold text-foreground tracking-tight">
              {isAddAccountMode ? t("add_account_title") : brandedAppName || t("sign_in")}
            </h1>
          )}
          {/* Under a heading that already says "Sign in" or "Add account" the
              subtitle would say it twice. */}
          {loginShowSubtitle && !isAddAccountMode && (brandedAppName || !loginShowHeading) && (
            <p className="text-sm text-muted-foreground mt-1.5">
              {t("subtitle")}
            </p>
          )}
          {!isAddAccountMode && <LoginWelcome place="card" title={loginWelcomeTitle} text={loginWelcomeText} />}
        </div>

        {/* Form section */}
        <div className="px-8 pb-8">
          <LoginNotices page={page} actions={actions} />

          <DesktopHandoffBanner page={page} />

          <PendingAccounts page={page} />

          {/* Dev Mode: One-click login */}
          {devMode ? (
            <div className="space-y-4">
              <Button
                type="button"
                className="w-full"
                onClick={handleDevLogin}
                disabled={isLoading}
              >
                {isLoading ? (
                  <div className="flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    {t("signing_in")}
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <LogIn className="w-4 h-4" />
                    {t("sign_in")}
                  </div>
                )}
              </Button>
              <p className="text-center text-xs text-muted-foreground">
                Dev mode - logging in as dev@localhost
              </p>
            </div>
          ) : oauthOnly && !passwordFallbackMode ? (
            <LoginSsoCard page={page} actions={actions} />
          ) : (
            <LoginPasswordForm page={page} actions={actions} />
          )}

          {/* The desktop app on its own, first sign-in: the way back to "My organisation
              gave me a Bulwark web address" (settings-p3-1). It asks before the restart. */}
          {IS_DESKTOP_BUILD && customServerMode && !isAddAccountMode && orgLinkOffered && (
            <p className="mt-4 text-center text-xs text-muted-foreground">
              <button
                type="button"
                data-testid="login-use-organisation"
                className="underline hover:text-foreground"
                onClick={() => {
                  void askAndChangeConnection({
                    title: tP3("connection.title"),
                    message: tP3("connection.message"),
                    confirm: tP3("connection.confirm"),
                    cancel: tCommonP3("cancel"),
                  }, "org");
                }}
              >
                {tP3("connection.org_link")}
              </button>
            </p>
          )}

          {(isAddAccountMode || cancelOffered) && (
            <div className="mt-4">
              <Button
                type="button"
                variant="ghost"
                className="w-full h-10 text-sm text-muted-foreground hover:text-foreground"
                data-testid="login-cancel"
                onClick={() => {
                  cancelLiteLogin();
                  if (isAddAccountMode) router.push('/');
                }}
              >
                {t("cancel")}
              </Button>
            </div>
          )}
        </div>
    </LoginFrame>
  );
}

// useSearchParams() in the page's hooks must sit under a Suspense boundary for the route to
// prerender (the static Lite build); at runtime the boundary never suspends.
export default function LoginPage() {
  const t = useTranslations("login");
  return (
    <Suspense fallback={<LoginSkeleton label={t("loading")} />}>
      <LoginPageContent />
    </Suspense>
  );
}
