"use client";

import { useAuthStore } from "@/stores/auth-store";
import { useThemeStore } from "@/stores/theme-store";
import { useShallow } from "zustand/react/shallow";
import { useConfig } from "@/hooks/use-config";
import { useHelpLinks } from "@/components/layout/help-links";
import { customServerAllowedByDesktopPolicy, jmapServerAllowedByDesktopPolicy } from "@/lib/desktop/policy";
import { useMemo, useState } from "react";
import { usePolicyStore } from "@/stores/policy-store";
import { loginHintFrom } from "@/lib/auth/login-hint";
import type { LoginShell } from "./use-login-shell";
import type { LoginTarget } from "./use-login-target";

/** The auth store, the theme, the admin's settings and the servers this page offers. */
export function useLoginConfig(page: LoginShell & LoginTarget) {
  const { desktopPolicy, isAddAccountMode, searchParams } = page;
  const { login, loginWithToken, loginDemo, isLoading, error, clearError, isAuthenticated } = useAuthStore();
  const { theme, setTheme, initializeTheme } = useThemeStore(useShallow((s) => ({ theme: s.theme, setTheme: s.setTheme, initializeTheme: s.initializeTheme })));
  const { appName, jmapServerUrl: configuredServerUrl, oauthEnabled, oauthOnly, oauthPasswordFallbackEnabled, oauthClientId: globalOauthClientId, oauthIssuerUrl: globalOauthIssuerUrl, oauthScopes, oauthResource, rememberMeEnabled, devMode, demoMode, loginLogoLightUrl, loginLogoDarkUrl, loginCompanyName, loginImprintUrl, loginPrivacyPolicyUrl, loginWebsiteUrl, loginUsernamePlaceholder, loginForgotPasswordUrl, loginLogoMaxHeight, loginLogoMaxWidth, loginShowHeading, loginShowSubtitle, loginShowTotp, loginShowTokenLogin, loginShowRememberMe, isLoading: configLoading, error: configError, autoSsoEnabled, embeddedMode: _embeddedMode, allowCustomJmapEndpoint: configAllowsCustomEndpoint, jmapServers: configuredServers, jmapServerAutoPickByDomain } = useConfig();
  const hasHelpLinks = useHelpLinks().length > 0;
  // The device's OS policy narrows what the server offers. A forced Bulwark server hides
  // the field for a server of one's own, unless that field is the only way to sign in there.
  const allowCustomJmapEndpoint = configAllowsCustomEndpoint && (customServerAllowedByDesktopPolicy(desktopPolicy) || !configuredServerUrl);
  // A server that is only an extra account (#1687) is offered when adding an
  // account, never on the first sign-in, also not picked by domain.
  const jmapServers = useMemo(
    () => configuredServers.filter((s) =>
      (isAddAccountMode || !s.extraAccountOnly)
      && (!desktopPolicy.AllowedJmapServers.value || jmapServerAllowedByDesktopPolicy(s.url, desktopPolicy))),
    [configuredServers, desktopPolicy, isAddAccountMode],
  );
  const resolvedTheme = useThemeStore((s) => s.resolvedTheme);
  const colorModeLocked = usePolicyStore((s) => s.getColorModePolicy().locked);

  // Login logo sizing: when a max height/width is configured, drop the fixed
  // 64×64 box so the logo (e.g. a wide wordmark) can render at its true size.
  const hasLogoSize = Boolean(loginLogoMaxHeight || loginLogoMaxWidth);
  const loginLogoStyle = hasLogoSize
    ? { maxHeight: loginLogoMaxHeight || undefined, maxWidth: loginLogoMaxWidth || undefined }
    : undefined;

  // The address typed on the desktop app's first screen (or named by a link): the form
  // starts with it, looks its server up at once and puts the caret in the next field.
  const [loginHint] = useState(() => loginHintFrom(searchParams.get("login_hint")));
  return { login, loginWithToken, loginDemo, isLoading, error, clearError, isAuthenticated, theme, setTheme, initializeTheme, appName, configuredServerUrl, oauthEnabled, oauthOnly, oauthPasswordFallbackEnabled, globalOauthClientId, globalOauthIssuerUrl, oauthScopes, oauthResource, rememberMeEnabled, devMode, demoMode, loginLogoLightUrl, loginLogoDarkUrl, loginCompanyName, loginImprintUrl, loginPrivacyPolicyUrl, loginWebsiteUrl, loginUsernamePlaceholder, loginForgotPasswordUrl, loginLogoMaxHeight, loginLogoMaxWidth, loginShowHeading, loginShowSubtitle, loginShowTotp, loginShowTokenLogin, loginShowRememberMe, configLoading, configError, autoSsoEnabled, _embeddedMode, configAllowsCustomEndpoint, configuredServers, jmapServerAutoPickByDomain, hasHelpLinks, allowCustomJmapEndpoint, jmapServers, resolvedTheme, colorModeLocked, hasLogoSize, loginLogoStyle, loginHint };
}

export type LoginConfig = ReturnType<typeof useLoginConfig>;
