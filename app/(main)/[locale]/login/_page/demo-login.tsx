"use client";

import { LoginFrame } from "@/components/auth/login-frame";
import { AlertCircle, Loader2, Play } from "@/components/icons";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { withBasePath } from "@/lib/browser-navigation";
import { LoginCornerControls, LoginFooter, loginHasFooter } from "./login-chrome";
import type { LoginParts } from "./login-actions";

/** Demo-only mode: only a large demo login button. */
export function DemoLoginPage({ page, actions }: LoginParts) {
  const { appName, demoLoading, error, isLoading, loginLogoDarkUrl, loginLogoLightUrl, resolvedTheme, shakeError, t } = page;
  const { handleDemoLogin } = actions;
  return (
    <LoginFrame size="wide" before=<LoginCornerControls page={page} /> footer={<LoginFooter page={page} />} footerNarrowOnly={!loginHasFooter(page)}>
      {/* Header with logo */}
      <div className="px-8 pt-12 pb-4 text-center">
        <div className="inline-flex items-center justify-center w-20 h-20 mb-6">
          <img
            src={withBasePath(resolvedTheme === 'dark' ? loginLogoDarkUrl : loginLogoLightUrl)}
            alt={appName}
            className="max-w-20 max-h-20 object-contain"
          />
        </div>
        <h1 className="text-3xl font-bold text-foreground tracking-tight">
          {appName}
        </h1>
        <p className="text-base text-muted-foreground mt-2 max-w-xs mx-auto leading-relaxed">
          {t("demo_tagline")}
        </p>
      </div>

      {/* Large demo button */}
      <div className="px-8 pb-10 pt-4">
        {error && (
          <div role="alert" className={cn(
            "mb-5 p-3 rounded-md border border-destructive/20 bg-destructive/5 flex items-start gap-3",
            shakeError && "animate-shake"
          )}>
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-destructive" aria-hidden="true" />
            <div className="flex-1 min-w-0">
              <p className="text-sm text-destructive leading-snug">
                {t(`error.${error}`) || t("error.generic")}
              </p>
            </div>
          </div>
        )}

        <Button
          type="button"
          className="w-full h-12 text-base font-semibold"
          onClick={handleDemoLogin}
          disabled={demoLoading || isLoading}
        >
          {demoLoading ? (
            <div className="flex items-center gap-3">
              <Loader2 className="w-5 h-5 animate-spin" />
              {t("demo_launching")}
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <Play className="w-5 h-5" />
              {t("demo_login_button")}
            </div>
          )}
        </Button>

        <p className="text-center text-sm text-muted-foreground mt-4 leading-relaxed">
          {t("demo_no_signup")}
        </p>
      </div>
    </LoginFrame>
  );
}

/** The demo button under the form. */
export function DemoButton({ page, actions }: LoginParts) {
  const { demoLoading, demoMode, isAddAccountMode, isLoading, t } = page;
  const { handleDemoLogin } = actions;
  return demoMode && !isAddAccountMode && (
    <div className="mt-4 pt-4 border-t border-border/40">
      <Button
        type="button"
        variant="outline"
        className="w-full"
        onClick={handleDemoLogin}
        disabled={demoLoading || isLoading}
      >
        {demoLoading ? (
          <div className="flex items-center gap-2">
            <Loader2 className="w-4 h-4 animate-spin" />
            {t("demo_launching")}
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <Play className="w-4 h-4" />
            {t("try_demo")}
          </div>
        )}
      </Button>
      <p className="text-center text-xs text-muted-foreground mt-2">
        {t("demo_description")}
      </p>
    </div>
  );
}
