"use client";

import { Loader2, LogIn, Check } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { cancelBrowserSignIn } from "@/lib/desktop/browser-sign-in";
import { offersOwnOAuth, type PublicJmapServerEntry } from "@/lib/admin/jmap-servers";
import type { LoginParts } from "./login-actions";
import type { LoginPage } from "./use-login-page";

/** In the app: the main way in, above the form, which stays as the other choice. */
export function BrowserSignInOption({ page, actions }: LoginParts) {
  const { desktopWaiting, isLoading, setDesktopWaiting, tBrowser } = page;
  const { browserSignInPrimary, browserSignInShown, handleBrowserSignIn } = actions;
  return browserSignInShown && (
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
}

/** The desktop app's sign-in, in the browser: says what this page is for. */
export function DesktopHandoffBanner({ page }: { page: LoginPage }) {
  const { isDesktopHandoff, tBrowser } = page;
  return isDesktopHandoff && (
    <p data-testid="desktop-handoff-banner" className="mb-4 text-center text-sm text-muted-foreground leading-relaxed">
      {tBrowser("handoff_banner")}
    </p>
  );
}

/** The device's OS policy refused the server. */
export function DesktopPolicyAlert({ page }: { page: LoginPage }) {
  const { desktopPolicyNotice } = page;
  return desktopPolicyNotice && (
    <p role="alert" data-testid="desktop-policy-notice" className="mt-2 p-3 rounded-md border border-warning/30 bg-warning/5 text-sm text-foreground leading-snug">
      {desktopPolicyNotice}
    </p>
  );
}

/** What the desktop app says about the server or a browser sign-in. */
export function DesktopNotice({ page }: { page: LoginPage }) {
  const { desktopNotice } = page;
  return desktopNotice && (
    <p role="alert" data-testid="desktop-notice" className="mt-2 p-3 rounded-md border border-warning/30 bg-warning/5 text-sm text-foreground leading-snug">
      {desktopNotice}
    </p>
  );
}

/** Server picker (when admin has configured a server list). Rendered by both the password form and the OAuth-only branch - with several servers the user has to pick which one SSO targets before the button starts the flow, since the selection drives OAuth discovery and the server_id sent to the callback (issue #799). */
export function ServerPicker({ page }: { page: LoginPage }) {
  const { domainAutoLocked, hasServerList, jmapServers, oauthLoading, reauthenticateAccount, selectedServer, setSelectedServerId, t } = page;
  return !reauthenticateAccount && hasServerList && jmapServers.length > 1 ? (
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
}

/** A button for each of the other servers with an OAuth client of their own. */
export function OtherOAuthButtons({ page, actions }: LoginParts) {
  const { isLoading, oauthLoading } = page;
  const { handleOAuthLogin } = actions;
  return (
    <>
      {otherOAuthServers(page).map((s) => (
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
      ))}
    </>
  );
}

/** Remember me, for the password and the SSO buttons. */
export function RememberMeBox({ page }: { page: LoginPage }) {
  const { rememberMe, setRememberMe, t } = page;
  return (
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
}

/**
 * Other servers in the list that sign in with their own OAuth client get a
 * button of their own, so signing in with Google does not first mean finding
 * the bridge in the server menu. Not in mobile handoff, which signs in
 * server-side against the selected server.
 */
export function otherOAuthServers(page: LoginPage): PublicJmapServerEntry[] {
  const { isMobileHandoff, jmapServers, selectedServer } = page;
  return isMobileHandoff
    ? []
    : jmapServers.filter((s) => offersOwnOAuth(s) && s.id !== selectedServer?.id);
}
