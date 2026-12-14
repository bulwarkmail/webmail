"use client";

import { Suspense } from "react";
import { useTranslations } from "next-intl";
import { LoginSkeleton } from "@/components/boot-skeleton/login-skeleton";
import { LoginFrame } from "@/components/auth/login-frame";
import { AlertCircle, Accessibility, Loader2, LogIn, Check, Play, Info, X, Password, EyeOff, Eye, ArrowBigUpDash, Shield, Sun, Moon, Monitor } from "@/components/icons";
import { LoginLanguagePicker } from "@/components/auth/login-language-picker";
import { cn } from "@/lib/utils";
import { ContextMenu, ContextMenuCheckItem } from "@/components/ui/context-menu";
import { openAccessibilityPanel } from "@/components/accessibility/accessibility-quick-panel";
import { HelpLinks } from "@/components/layout/help-links";
import { Button } from "@/components/ui/button";
import { cancelBrowserSignIn } from "@/lib/desktop/browser-sign-in";
import { offersOwnOAuth } from "@/lib/admin/jmap-servers";
import { WebAppCodeEntry } from "@/components/auth/web-app-code-entry";
import { parkSignInTarget } from "@/lib/auth/parked-sign-in";
import { useAuthStore } from "@/stores/auth-store";
import { clearWebAppSignIn } from "@/lib/auth/web-app-handoff-client";
import { withBasePath } from "@/lib/browser-navigation";
import { MobileHandoffConsent } from "@/components/auth/mobile-handoff-consent";
import { desktopHandoffPort, desktopHandoffDeclineUrl } from "@/lib/auth/mobile-handoff";
import { wipeNoteText } from "@/components/offline/device-wipe-host";
import { accountRefusedByDesktopPolicy } from "@/lib/desktop/refused-accounts";
import { IconButton } from "@/components/ui/icon-button";
import { Block } from "@/components/boot-skeleton/kit";
import { Input } from "@/components/ui/input";
import { LoginServerField } from "@/components/auth/login-server-field";
import { serverHostLabel } from "@/lib/auth/mail-server-address";
import { IS_DESKTOP_BUILD } from "@/lib/desktop/flag";
import { askAndChangeConnection } from "@/lib/desktop/change-connection";
import { useLoginPage } from "./_page/use-login-page";
import { createLoginSuggestionActions } from "./_page/login-suggestion-actions";
import { createLoginProviderActions } from "./_page/login-provider-actions";
import { createLoginBrowserSignInActions } from "./_page/login-browser-sign-in-actions";
import { createLoginSubmitActions } from "./_page/login-submit-actions";

/** Labels are keys under settings.appearance.theme. */
const THEME_OPTIONS = [
  { value: "light" as const, icon: Sun, label: "light" },
  { value: "dark" as const, icon: Moon, label: "dark" },
  { value: "system" as const, icon: Monitor, label: "system" },
];

function LoginPageContent() {
  const page = useLoginPage();
  const { accessToken, accounts, allowCustomJmapEndpoint, appName, autoServer, autoSsoTriggered, canLookUpServer, capsLockId, capsLockOn, clearError, colorModeLocked, configError, configLoading, credentialsBlamed, customServerMode, demoLoading, demoMode, desktopNotice, desktopPolicy, desktopPolicyNotice, desktopTarget, desktopWaiting, devMode, domainAutoLocked, emailNeeded, error, errorId, errorProps, expiredDraftsUnsaved, filteredSuggestions, formData, handleThemeSelect, hasHelpLinks, hasLogoSize, hasServerList, hydrating, inputRef, isAddAccountMode, isDesktopHandoff, isLoading, isMobileHandoff, jmapEndpoint, jmapServers, liteOAuthFailed, liteSsoOffered, liteSsoRequired, loginCompanyName, loginForgotPasswordUrl, loginHint, loginImprintUrl, loginLogoDarkUrl, loginLogoLightUrl, loginLogoStyle, loginPrivacyPolicyUrl, loginShowHeading, loginShowSubtitle, loginShowTokenLogin, loginShowTotp, loginUsernamePlaceholder, loginWebsiteUrl, lookupForAddress, mobileState, oauthDiscoveryDone, oauthIssuerMismatch, oauthLoading, oauthMetadata, oauthOnly, orgLinkOffered, outboxLost, params, passwordFallbackAvailable, passwordFallbackMode, passwordInputRef, pendingHandoff, pendingServersShown, reauthenticateAccount, reauthenticateId, refusedWaiting, rememberMe, resolvedTheme, router, savedUsernames, selectedServer, selectedSuggestionIndex, serverChanging, serverError, serverFieldOpen, serverInputRef, serverOauthEnabled, serverUrl, sessionEnd, sessionExpired, setAccessToken, setCapsLockOn, setDesktopWaiting, setFormData, setHandoffError, setJmapEndpoint, setPasswordFallbackMode, setPendingHandoff, setReauthenticateId, setRememberMe, setSelectedServerId, setServerChanging, setServerEditing, setServerError, setServerFocusRequest, setSessionExpired, setShowPassword, setShowTotpField, setSsoForAccount, setTokenMode, setTotpCode, setWebAppPending, shakeError, showPassword, showRememberMe, showThemeMenu, showTotpField, shownError, signInWithToken, suggestionId, suggestionsHintId, suggestionsId, suggestionsOpen, suggestionsRef, t, tAccessibilityPanel, tBrowser, tCommonP3, tLogin, tLoginA11y, tOffline, tOfflineWipe, tP3, tSessionLimits, tSidebar, tTheme, theme, themeButtonRef, themeMenu, themeMenuRef, tokenBlamed, tokenInputRef, totpBlamed, totpCode, totpInputRef, unsupportedMailProvider, webAppPending, wipeLost } = page;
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

  // Built after the returns above, in this order: building them sets the refs
  // the SSO triggers start them through.
  const suggestionActions = createLoginSuggestionActions(page);
  const providerActions = createLoginProviderActions(page);
  const browserSignInActions = createLoginBrowserSignInActions({ ...page, ...suggestionActions });
  const submitActions = createLoginSubmitActions({ ...page, ...suggestionActions, ...providerActions });
  const { handleKeyDown, handleUsernameChange, handleUsernameClick, removeUsername, selectSuggestion } = suggestionActions;
  const { handleOAuthLogin } = providerActions;
  const { browserSignInPrimary, browserSignInShown, handleBrowserSignIn } = browserSignInActions;
  const { handleDemoLogin, handleDevLogin, handleSubmit } = submitActions;

  const currentThemeOption = THEME_OPTIONS.find(o => o.value === theme) || THEME_OPTIONS[2];
  // "Webmail" is the default name, not a brand: the heading then says what the page is for.
  const brandedAppName = appName && appName !== "Webmail" ? appName : "";
  const CurrentThemeIcon = currentThemeOption.icon;

  // The corner: the language, and the theme menu, hidden while the theme
  // policy locks the mode (#1280).
  const cornerControls = (
    <div data-window-beside-controls="" className="absolute top-5 end-5 z-10 flex items-center gap-2">
      <LoginLanguagePicker />
      <div className="relative" ref={themeMenuRef} hidden={colorModeLocked} suppressHydrationWarning>
        <button
          type="button"
          ref={themeButtonRef}
          onClick={(e) => (showThemeMenu ? themeMenu.closeContextMenu() : themeMenu.openContextMenuFrom(e.currentTarget, null, "end"))}
          className={cn(
            "flex items-center justify-center w-9 h-9 rounded-md border border-border transition-colors",
            showThemeMenu
              ? "bg-accent text-accent-foreground"
              : "bg-background text-muted-foreground hover:text-foreground hover:bg-muted"
          )}
          aria-label={`${tLogin("theme_button")}: ${tTheme(currentThemeOption.label)}`}
          title={tLogin("theme_button")}
          aria-expanded={showThemeMenu}
          aria-haspopup="menu"
          data-testid="login-theme-button"
        >
          <CurrentThemeIcon className="w-4 h-4" aria-hidden="true" />
        </button>

        <ContextMenu
          ref={themeMenu.menuRef}
          isOpen={showThemeMenu}
          position={themeMenu.contextMenu.position}
          onClose={themeMenu.closeContextMenu}
          label={tTheme("label")}
        >
          {THEME_OPTIONS.map((option) => (
            <ContextMenuCheckItem
              key={option.value}
              kind="radio"
              icon={option.icon}
              checked={theme === option.value}
              label={tTheme(option.label)}
              onClick={() => handleThemeSelect(option.value)}
            />
          ))}
        </ContextMenu>
      </div>
    </div>
  );

  // Under the card: the company, its links and help. With none of them set,
  // the footer is the accessibility link alone and shows in a narrow window only.
  const footerLinkClass = "text-xs text-muted-foreground hover:text-foreground hover:underline underline-offset-2 transition-colors";
  const hasFooter = !!(loginCompanyName || loginImprintUrl || loginPrivacyPolicyUrl || loginWebsiteUrl) || hasHelpLinks;
  const loginFooter = (
    <>
      {/* Where the window is too narrow for the button in its corner
          (accessibility-quick-panel.tsx), which would lie on the form. */}
      <button
        type="button"
        onClick={openAccessibilityPanel}
        className="md:hidden inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
        data-testid="login-accessibility-link"
      >
        <Accessibility className="w-4 h-4" aria-hidden="true" />
        {tAccessibilityPanel("button")}
      </button>
      {loginCompanyName && (
        <p className="text-center text-xs text-muted-foreground font-medium">
          {loginCompanyName}
        </p>
      )}
      {(loginImprintUrl || loginPrivacyPolicyUrl || loginWebsiteUrl) && (
        <div className="flex items-center gap-3 flex-wrap justify-center">
          {loginWebsiteUrl && (
            <a href={loginWebsiteUrl} target="_blank" rel="noopener noreferrer" className={footerLinkClass}>
              {t("website")}
            </a>
          )}
          {loginImprintUrl && (
            <a href={loginImprintUrl} target="_blank" rel="noopener noreferrer" className={footerLinkClass}>
              {t("imprint")}
            </a>
          )}
          {loginPrivacyPolicyUrl && (
            <a href={loginPrivacyPolicyUrl} target="_blank" rel="noopener noreferrer" className={footerLinkClass}>
              {t("privacy_policy")}
            </a>
          )}
        </div>
      )}
      <HelpLinks listClassName="justify-center" />
    </>
  );

  // Server picker (when admin has configured a server list). Rendered by both
  // the password form and the OAuth-only branch - with several servers the user
  // has to pick which one SSO targets before the button starts the flow, since
  // the selection drives OAuth discovery and the server_id sent to the callback
  // (issue #799).
  // In the app: the main way in, above the form, which stays as the other choice.
  const browserSignInOption = browserSignInShown && (
    <div className="space-y-3">
      <Button
        type="button"
        variant={browserSignInPrimary ? undefined : "outline"}
        className="w-full"
        onClick={handleBrowserSignIn}
        disabled={desktopWaiting || isLoading}
        data-testid="desktop-browser-sign-in"
      >
        {desktopWaiting ? <Loader2 className="w-4 h-4 animate-spin me-2" /> : <LogIn className="w-4 h-4 me-2" />}
        {desktopWaiting ? tBrowser("waiting") : tBrowser("button")}
      </Button>
      {desktopWaiting && (
        <p role="status" data-testid="desktop-browser-waiting" className="text-center text-xs text-muted-foreground leading-relaxed">
          {tBrowser("waiting_hint")}{" "}
          <button
            type="button"
            className="underline hover:text-foreground"
            data-testid="desktop-browser-cancel"
            onClick={() => {
              cancelBrowserSignIn();
              setDesktopWaiting(false);
            }}
          >
            {tBrowser("cancel")}
          </button>
        </p>
      )}
      <div className="flex items-center gap-3 text-xs text-muted-foreground py-1">
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
        <span>{tBrowser("or_here")}</span>
        <span aria-hidden="true" className="h-px flex-1 bg-border" />
      </div>
    </div>
  );

  // The desktop app's sign-in, in the browser: says what this page is for.
  const desktopHandoffBanner = isDesktopHandoff && (
    <p data-testid="desktop-handoff-banner" className="mb-4 text-center text-sm text-muted-foreground leading-relaxed">
      {tBrowser("handoff_banner")}
    </p>
  );

  const desktopPolicyAlert = desktopPolicyNotice && (
    <p role="alert" data-testid="desktop-policy-notice" className="mt-2 p-3 rounded-md border border-warning/30 bg-warning/5 text-sm text-foreground leading-snug">
      {desktopPolicyNotice}
    </p>
  );

  const serverPicker = !reauthenticateAccount && hasServerList && jmapServers.length > 1 ? (
    <div className="space-y-1.5">
      <label htmlFor="jmap-server-select" className="block text-sm font-medium text-foreground">
        {t("jmap_server_label")}
      </label>
      <select
        id="jmap-server-select"
        value={selectedServer?.id ?? ""}
        onChange={(e) => setSelectedServerId(e.target.value)}
        disabled={domainAutoLocked || oauthLoading}
        className="h-10 w-full px-3 bg-background border border-input rounded-md transition-colors text-sm text-foreground disabled:opacity-70 disabled:cursor-not-allowed"
      >
        {jmapServers.map((s) => (
          <option key={s.id} value={s.id}>{s.label}</option>
        ))}
      </select>
      {domainAutoLocked && (
        <p className="text-xs text-muted-foreground leading-snug">
          {t("jmap_server_auto_picked")}
        </p>
      )}
    </div>
  ) : null;

  // Other servers in the list that sign in with their own OAuth client get a
  // button of their own, so signing in with Google does not first mean finding
  // the bridge in the server menu. Not in mobile handoff, which signs in
  // server-side against the selected server.
  const otherOauthServers = isMobileHandoff
    ? []
    : jmapServers.filter((s) => offersOwnOAuth(s) && s.id !== selectedServer?.id);
  const otherOauthButtons = otherOauthServers.map((s) => (
    <Button
      key={s.id}
      type="button"
      variant="outline"
      className="w-full"
      onClick={() => handleOAuthLogin(s)}
      disabled={oauthLoading || isLoading}
    >
      <LogIn className="w-4 h-4 me-2" />
      {s.oauth?.buttonLabel}
    </Button>
  ));

  const rememberMeBox = (
    <label className="flex items-center gap-2.5 cursor-pointer group select-none pt-1">
      <span className="relative flex items-center justify-center">
        <input
          type="checkbox"
          checked={rememberMe}
          onChange={(e) => setRememberMe(e.target.checked)}
          className="peer sr-only"
        />
        <span className="flex items-center justify-center w-[18px] h-[18px] rounded-[5px] border border-input bg-background peer-checked:bg-primary peer-checked:border-primary peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--focus-ring-color)] transition-all duration-200">
          {rememberMe && (
            <Check className="w-3 h-3 text-primary-foreground" stroke={3} aria-hidden="true" />
          )}
        </span>
      </span>
      <span className="text-sm text-muted-foreground group-hover:text-foreground transition-colors">
        {t("remember_me")}
      </span>
    </label>
  );

  // Demo-only mode: show only a large demo login button
  if (webAppPending) {
    const waiting = webAppPending;
    return (
      <LoginFrame before={cornerControls} footer={loginFooter} footerNarrowOnly={!hasFooter}>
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

  if (demoMode && !isAddAccountMode) {
    return (
      <LoginFrame size="wide" before={cornerControls} footer={loginFooter} footerNarrowOnly={!hasFooter}>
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
          {cornerControls}
        </>
      }
      footer={loginFooter}
      footerNarrowOnly={!hasFooter}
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
        </div>

        {/* Form section */}
        <div className="px-8 pb-8">
          {wipeLost !== null && (
            <div className="mb-5 p-3 rounded-md border border-warning/30 bg-warning/5 text-sm text-foreground" role="status" data-testid="device-wipe-note">
              {wipeNoteText(wipeLost, tOfflineWipe)}
            </div>
          )}
          {refusedWaiting.map((wait) => {
            const date = new Date(wait.until).toLocaleDateString(String(params?.locale ?? "en"), { dateStyle: "medium" });
            const prefix = wait.kind === "session" ? "session_waiting" : "refused_waiting";
            return (
              <div key={wait.until} className="mb-5 p-3 rounded-md border border-warning/30 bg-warning/5 text-sm text-foreground" role="status" data-testid="login-refused-waiting">
                {wait.unsent === null ? tOfflineWipe(`${prefix}_unknown`, { date }) : tOfflineWipe(prefix, { count: wait.unsent, date })}
              </div>
            );
          })}
          {outboxLost.length > 0 && (
            <div className="mb-5 p-3 rounded-md border border-warning/30 bg-warning/5 text-sm text-foreground [overflow-wrap:anywhere]" role="status" data-testid="session-outbox-lost">
              {tOffline("signout.lost", { subjects: outboxLost.map((s) => s || tOffline("outbox.no_subject")).join(", ") })}
            </div>
          )}

          {/* Session Expired Banner */}
          {sessionExpired && (
            <div
              className="mb-5 p-3 rounded-md border border-info/20 bg-info/5 flex items-start gap-2.5"
              role="status"
              aria-live="polite"
            >
              <Info className="w-4 h-4 mt-0.5 shrink-0 text-info" aria-hidden="true" />
              <div className="flex-1 min-w-0 flex items-start gap-2">
                <p className="text-sm text-info flex-1 leading-snug" data-testid="session-expired-reason">
                  {sessionEnd?.kind === "idle"
                    ? tSessionLimits("reason_idle", { minutes: sessionEnd.minutes })
                    : sessionEnd?.kind === "max"
                      ? tSessionLimits("reason_max", { hours: sessionEnd.hours })
                      : t("session_expired")}
                  {(sessionEnd?.draftsUnsaved || expiredDraftsUnsaved) && (
                    <span className="block mt-1" data-testid="session-drafts-not-saved">{tSessionLimits("drafts_not_saved")}</span>
                  )}
                </p>
                <button
                  type="button"
                  onClick={() => setSessionExpired(false)}
                  className="-m-1 p-1 rounded-md text-info hover:bg-info/10 transition-colors flex-shrink-0"
                  aria-label={t("dismiss")}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Error Message. Asking for the code is the next step of a
              sign-in that worked so far, not a failure (#1422). */}
          {shownError && (
            <div
              className={cn(
                "mb-5 p-3 rounded-md border flex items-start gap-2.5",
                shownError === 'totp_required' ? "border-info/20 bg-info/5 text-info" : "border-destructive/20 bg-destructive/5 text-destructive",
                shakeError && "animate-shake"
              )}
              data-testid="login-error"
              role={shownError === 'totp_required' ? "status" : "alert"}
            >
              {shownError === 'totp_required' ? <Info className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" /> : <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />}
              <div className="flex-1 min-w-0">
                <p id={errorId} className="text-sm leading-snug">
                  {shownError === 'invalid_credentials' && showTotpField && totpCode
                    ? t('error.totp_invalid')
                    : t(`error.${shownError}`) || t("error.generic")}
                </p>
              </div>
            </div>
          )}

          {desktopHandoffBanner}

          {!isMobileHandoff && accounts.some((account) => account.awaitingSignIn) && (
            <ul data-testid="pending-accounts" aria-label={t("recent_accounts")} className="mb-5 divide-y divide-border border-y border-border">
              {accounts.filter((account) => account.awaitingSignIn).map((account) => (
                <li key={account.id} className="flex items-center gap-1 py-1">
                  {/* The row is the button: an address and both actions don't fit side by side in the card. */}
                  <button type="button" data-testid="pending-account-sign-in" className="-ms-2 min-w-0 flex-1 rounded-md px-2 py-1.5 text-start transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-50" disabled={isLoading || oauthLoading || accountRefusedByDesktopPolicy(account, desktopPolicy)} onClick={() => {
                      setReauthenticateId(account.id);
                      setFormData({ username: account.username, password: "" });
                      setTotpCode("");
                      setAccessToken("");
                      clearError();
                      if (oauthOnly && !passwordFallbackMode) {
                        // A kept password account has a password form to
                        // return to; only an account that signed in at the
                        // provider has to go through SSO again.
                        if (account.authMode === 'oauth' || !passwordFallbackAvailable) setSsoForAccount(account.id);
                        else {
                          setPasswordFallbackMode(true);
                          // The address is filled in: the password is what's missing.
                          setTimeout(() => passwordInputRef.current?.focus(), 50);
                        }
                      } else {
                        setTimeout(() => passwordInputRef.current?.focus(), 50);
                      }
                    }}>
                    <span className="block text-sm font-medium wrap-anywhere" dir="auto">{account.username}</span>
                    {pendingServersShown && (
                      <span className="block text-xs text-muted-foreground wrap-anywhere" dir="auto" data-testid="pending-account-server">{account.serverUrl}</span>
                    )}
                    <span className="block text-xs text-muted-foreground">{tSidebar("sign_in_again")}</span>
                  </button>
                  <IconButton className="shrink-0" data-testid="pending-account-remove" disabled={isLoading || oauthLoading} label={t("remove_account_from_list", { username: account.username })} title={t("remove_from_history")} onClick={() => {
                      useAuthStore.getState().removeAccount(account.id);
                      if (reauthenticateId === account.id) {
                        setReauthenticateId(null);
                        setFormData({ username: "", password: "" });
                      }
                    }}>
                      <X aria-hidden="true" />
                    </IconButton>
                </li>
              ))}
            </ul>
          )}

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
            /* OAuth-only mode: server picker (if any) plus the SSO button */
            <div className="space-y-4">
              {serverPicker}
              {desktopPolicyAlert}
              {oauthMetadata && showRememberMe && rememberMeBox}
              {browserSignInOption}
              {oauthMetadata ? (
                <Button
                  type="button"
                  variant={browserSignInShown ? "outline" : undefined}
                  className="w-full"
                  onClick={() => handleOAuthLogin()}
                  disabled={oauthLoading}
                >
                  {oauthLoading ? (
                    <div className="flex items-center gap-2">
                      <Loader2 className="w-4 h-4 animate-spin" />
                      {t("signing_in")}
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <LogIn className="w-4 h-4" />
                      {selectedServer?.oauth?.buttonLabel || t("sign_in_sso")}
                    </div>
                  )}
                </Button>
              ) : oauthDiscoveryDone ? (
                <div className="p-3 rounded-md border border-warning/30 bg-warning/5 flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-warning" aria-hidden="true" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-foreground leading-snug">
                      {oauthIssuerMismatch ? t("error.oauth_issuer_mismatch") : t("error.oauth_discovery_failed")}
                    </p>
                  </div>
                </div>
              ) : (
                // Where the sign-in button goes once the provider answers.
                <Block className="w-full h-10 rounded-md" />
              )}
              {desktopNotice && (
                <p role="alert" data-testid="desktop-notice" className="mt-2 p-3 rounded-md border border-warning/30 bg-warning/5 text-sm text-foreground leading-snug">
                  {desktopNotice}
                </p>
              )}
              {passwordFallbackAvailable && (
                <button
                  type="button"
                  onClick={() => {
                    clearError();
                    setPasswordFallbackMode(true);
                    setTimeout(() => inputRef.current?.focus(), 50);
                  }}
                  className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
                >
                  <Password className="w-3.5 h-3.5" />
                  {t("password_toggle")}
                </button>
              )}
            </div>
          ) : (
            /* Login Form */
            <form onSubmit={handleSubmit} className="space-y-5">
              <fieldset disabled={isLoading} className="space-y-4">
                {serverPicker}

                {!customServerMode && browserSignInOption}

                {/* Username field. The access token names the account, so
                    token sign-in has none. */}
                <div className={cn("space-y-1.5", signInWithToken && "hidden")}>
                  <label htmlFor="username" className="block text-sm font-medium text-foreground">
                    {t("username_label")}
                  </label>
                  <div className="relative">
                    <Input
                      ref={inputRef}
                      id="username"
                      type="text"
                      // Addresses read left to right; in RTL the text stays at the
                      // side the label starts.
                      dir="ltr"
                      className="rtl:text-right"
                      value={formData.username}
                      onChange={handleUsernameChange}
                      onClick={handleUsernameClick}
                      onKeyDown={handleKeyDown}
                      placeholder={loginUsernamePlaceholder || t("username_placeholder")}
                      required={!signInWithToken}
                      // Password managers fill and save the pair by this (WCAG 3.3.8).
                      autoComplete="username"
                      // With the address handed over, the password is what's missing.
                      autoFocus={!loginHint}
                      // The recent accounts are a combobox's list: the arrow
                      // keys move through them while the focus stays here.
                      role={savedUsernames.length > 0 ? "combobox" : undefined}
                      aria-autocomplete={savedUsernames.length > 0 ? "list" : undefined}
                      aria-expanded={savedUsernames.length > 0 ? suggestionsOpen : undefined}
                      aria-controls={suggestionsOpen ? suggestionsId : undefined}
                      aria-activedescendant={suggestionsOpen && selectedSuggestionIndex >= 0 ? suggestionId(selectedSuggestionIndex) : undefined}
                      aria-invalid={credentialsBlamed || undefined}
                      aria-describedby={[credentialsBlamed ? errorId : null, suggestionsOpen ? suggestionsHintId : null].filter(Boolean).join(" ") || undefined}
                    />

                    {/* Recent accounts on this device */}
                    {suggestionsOpen && (
                      <>
                        <span id={suggestionsHintId} className="sr-only">{t("recent_accounts_hint")}</span>
                        <ul
                          ref={suggestionsRef}
                          id={suggestionsId}
                          role="listbox"
                          aria-label={t("recent_accounts")}
                          className="absolute top-full mt-1.5 w-full bg-background border border-border rounded-md shadow-lg z-50 overflow-hidden"
                        >
                          {filteredSuggestions.map((username, index) => (
                            <li
                              key={username}
                              id={suggestionId(index)}
                              role="option"
                              aria-selected={index === selectedSuggestionIndex}
                              aria-label={username}
                              className={cn(
                                "px-3.5 py-2.5 flex items-center justify-between hover:bg-muted cursor-pointer transition-colors",
                                index === selectedSuggestionIndex && "bg-muted"
                              )}
                              // Keep the focus (and the caret) in the field.
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => selectSuggestion(username)}
                            >
                              <span className="text-sm text-foreground">{username}</span>
                              {/* Out of the tab order: from the keyboard, Delete
                                  removes the highlighted account. Named, so
                                  voice control can still press it. */}
                              <button
                                type="button"
                                tabIndex={-1}
                                onClick={(e) => removeUsername(username, e)}
                                className="p-1 hover:bg-secondary rounded-md transition-colors"
                                aria-label={t("remove_account_from_list", { username })}
                                title={t("remove_from_history")}
                              >
                                <X className="w-3 h-3 text-muted-foreground" aria-hidden="true" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </div>
                  {emailNeeded && (
                    <p role="alert" data-testid="login-email-needed" className="text-xs text-destructive leading-snug">
                      {tLogin("email_needed")}
                    </p>
                  )}
                </div>

                {customServerMode && (
                  <LoginServerField
                    ref={serverInputRef}
                    lookup={canLookUpServer ? lookupForAddress?.status ?? "idle" : "idle"}
                    server={autoServer}
                    editing={serverFieldOpen}
                    value={jmapEndpoint}
                    onChange={(value) => {
                      setJmapEndpoint(value);
                      setServerEditing(true);
                      setServerError(null);
                    }}
                    onEdit={() => {
                      setJmapEndpoint(autoServer ? serverHostLabel(autoServer) : "");
                      setServerEditing(true);
                      setServerChanging(true);
                      setServerFocusRequest((n) => n + 1);
                    }}
                    changing={serverChanging}
                    provider={unsupportedMailProvider}
                    error={serverError}
                    showTrouble={!IS_DESKTOP_BUILD}
                  />
                )}

                {customServerMode && browserSignInOption}

                {/* Password field. Hidden for an account that signs in at an
                    external provider (Lite on Stalwart): the submit button is
                    the SSO button then. */}
                <div className={cn("space-y-1.5", (liteSsoRequired || signInWithToken) && "hidden")}>
                  <label htmlFor="password" className="block text-sm font-medium text-foreground">
                    {t("password_label")}
                  </label>
                  <div className="relative">
                    <Input
                      ref={passwordInputRef}
                      id="password"
                      type={showPassword ? "text" : "password"}
                      dir="ltr"
                      value={formData.password}
                      onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                      className="pe-10 rtl:pe-3 rtl:ps-10 rtl:text-right aria-invalid:border-destructive aria-invalid:ring-2 aria-invalid:ring-destructive/20"
                      placeholder={t("password_placeholder")}
                      required={!liteSsoRequired && !signInWithToken}
                      autoComplete="current-password"
                      autoFocus={!!loginHint}
                      {...errorProps(credentialsBlamed)}
                      aria-describedby={[credentialsBlamed ? errorId : null, capsLockOn ? capsLockId : null].filter(Boolean).join(" ") || undefined}
                      onKeyDown={(e) => setCapsLockOn(e.getModifierState("CapsLock"))}
                      onKeyUp={(e) => setCapsLockOn(e.getModifierState("CapsLock"))}
                      onBlur={() => setCapsLockOn(false)}
                    />
                    {/* In the tab order, so keyboard users can check what
                        they typed. One name, the state in aria-pressed. */}
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute end-3 top-1/2 -translate-y-1/2 p-1 rounded-md text-muted-foreground hover:text-foreground transition-colors"
                      aria-label={t("show_password")}
                      aria-pressed={showPassword}
                      aria-controls="password"
                      title={showPassword ? t("hide_password") : t("show_password")}
                    >
                      {showPassword ? (
                        <EyeOff className="w-4 h-4" aria-hidden="true" />
                      ) : (
                        <Eye className="w-4 h-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  {/* Always in the page, so a screen reader hears it when it fills. */}
                  <p
                    id={capsLockId}
                    role="status"
                    data-testid="login-caps-lock"
                    className={capsLockOn ? "flex items-center gap-1.5 text-xs text-foreground" : "sr-only"}
                  >
                    {capsLockOn && (
                      <>
                        <ArrowBigUpDash className="w-3.5 h-3.5 text-warning" aria-hidden="true" />
                        {tLoginA11y("caps_lock_on")}
                      </>
                    )}
                  </p>
                  {/* Where the operator's users reset a password. The config
                      route only serves http(s); checked again for a config
                      from elsewhere (Lite). */}
                  {/^https?:\/\//i.test(loginForgotPasswordUrl) && (
                    <p className="text-end">
                      <a
                        href={loginForgotPasswordUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid="login-forgot-password"
                        className="text-xs text-muted-foreground hover:text-foreground hover:underline underline-offset-2 transition-colors"
                      >
                        {t("forgot_password")}
                      </a>
                    </p>
                  )}
                </div>

                {signInWithToken && (
                  <div className="space-y-1.5">
                    <label htmlFor="access-token" className="block text-sm font-medium text-foreground">
                      {t("token_label")}
                    </label>
                    <Input
                      ref={tokenInputRef}
                      id="access-token"
                      type="password"
                      dir="ltr"
                      value={accessToken}
                      onChange={(e) => setAccessToken(e.target.value)}
                      className="font-mono rtl:text-right"
                      placeholder={t("token_placeholder")}
                      required
                      autoComplete="off"
                      spellCheck={false}
                      data-lpignore="true"
                      {...errorProps(tokenBlamed)}
                    />
                    <p className="text-xs text-muted-foreground leading-snug">
                      {t("token_hint")}
                    </p>
                  </div>
                )}

                {/* 2FA toggle / field. The manual toggle can be hidden via
                    LOGIN_SHOW_TOTP (loginShowTotp) for deployments whose mail
                    server has no per-account TOTP (auth delegated to an
                    external directory); server-required TOTP still shows. */}
                {liteSsoRequired || signInWithToken ? null : !showTotpField ? (
                  loginShowTotp ? (
                  <button
                    type="button"
                    onClick={() => {
                      setShowTotpField(true);
                      setTimeout(() => totpInputRef.current?.focus(), 50);
                    }}
                    className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
                  >
                    <Shield className="w-3.5 h-3.5" />
                    {t("totp_toggle")}
                  </button>
                  ) : null
                ) : (
                  <div className="space-y-1.5">
                    <label htmlFor="totp" className="block text-sm font-medium text-foreground">
                      {t("totp_label")}
                    </label>
                    <Input
                      ref={totpInputRef}
                      id="totp"
                      type="text"
                      dir="ltr"
                      inputMode="numeric"
                      maxLength={6}
                      value={totpCode}
                      onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ''))}
                      className={cn(
                        "text-center font-mono tracking-widest",
                        error === 'totp_required' && "border-primary ring-2 ring-primary/30"
                      )}
                      placeholder={t("totp_placeholder")}
                      autoComplete="one-time-code"
                      {...errorProps(totpBlamed)}
                    />
                  </div>
                )}

                {loginShowTokenLogin && !isMobileHandoff && !liteSsoRequired && (() => {
                  const tokenToggle = (
                    <button
                      type="button"
                      data-testid="login-token-toggle"
                      onClick={() => {
                        clearError();
                        setTokenMode(!signInWithToken);
                        setTimeout(() => (signInWithToken ? inputRef : tokenInputRef).current?.focus(), 50);
                      }}
                      className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground transition-colors"
                    >
                      <Password className="w-3.5 h-3.5" />
                      {signInWithToken ? t("password_toggle") : t("token_toggle")}
                    </button>
                  );
                  // Few people have a token: the way back to the password stays in sight,
                  // the way to a token waits behind "Other ways to sign in".
                  return signInWithToken ? tokenToggle : (
                    <details className="text-xs text-muted-foreground" data-testid="login-other-ways">
                      <summary className="cursor-pointer hover:text-foreground w-fit">{tLogin("other_ways")}</summary>
                      <div className="mt-2 ps-1">{tokenToggle}</div>
                    </details>
                  );
                })()}

                {/* Remember me, for the password and the SSO buttons below */}
                {showRememberMe && rememberMeBox}
              </fieldset>

              <Button
                type="submit"
                data-testid="login-submit"
                variant={browserSignInPrimary ? "outline" : undefined}
                className="w-full"
                disabled={isLoading || (liteSsoRequired && oauthLoading)}
              >
                {isLoading || (liteSsoRequired && oauthLoading) ? (
                  <div className="flex items-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin" />
                    {t("signing_in")}
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <LogIn className="w-4 h-4" />
                    {liteSsoRequired ? t("sign_in_sso") : t("sign_in")}
                  </div>
                )}
              </Button>

              {(oauthMetadata || liteSsoOffered || otherOauthButtons.length > 0) && (
                <>
                  <div className="flex items-center gap-3 text-xs text-muted-foreground my-2">
                    <span aria-hidden="true" className="h-px flex-1 bg-border" />
                    <span>{t("or")}</span>
                    <span aria-hidden="true" className="h-px flex-1 bg-border" />
                  </div>

                  {(oauthMetadata || liteSsoOffered) && (
                    <Button
                      type="button"
                      variant="outline"
                      className="w-full"
                      onClick={() => handleOAuthLogin()}
                      disabled={oauthLoading || isLoading}
                    >
                      {oauthLoading ? (
                        <Loader2 className="w-4 h-4 animate-spin me-2" />
                      ) : (
                        <LogIn className="w-4 h-4 me-2" />
                      )}
                      {selectedServer?.oauth?.buttonLabel || t("sign_in_sso")}
                    </Button>
                  )}
                  {otherOauthButtons}
                </>
              )}

              {desktopPolicyAlert}
              {desktopNotice && (
                <p role="alert" data-testid="desktop-notice" className="mt-2 p-3 rounded-md border border-warning/30 bg-warning/5 text-sm text-foreground leading-snug">
                  {desktopNotice}
                </p>
              )}
              {((serverOauthEnabled && oauthDiscoveryDone && !oauthMetadata) || liteOAuthFailed) && (
                <div className="mt-2 p-3 rounded-md border border-warning/30 bg-warning/5 flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 mt-0.5 shrink-0 text-warning" aria-hidden="true" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm text-foreground leading-snug">
                      {oauthIssuerMismatch && !liteOAuthFailed ? t("error.oauth_issuer_mismatch") : t("error.oauth_discovery_failed")}
                    </p>
                  </div>
                </div>
              )}
            </form>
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

          {isAddAccountMode && (
            <div className="mt-4">
              <Button
                type="button"
                variant="ghost"
                className="w-full h-10 text-sm text-muted-foreground hover:text-foreground"
                onClick={() => router.push('/')}
              >
                {t("cancel")}
              </Button>
            </div>
          )}

          {/* Demo Mode Button */}
          {demoMode && !isAddAccountMode && (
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
