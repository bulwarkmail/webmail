"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "@/i18n/navigation";
import { useConfig } from "@/hooks/use-config";
import { useBuiltInAppsShown, type BuiltInAppsShown } from "@/hooks/use-built-in-apps-shown";
import { useAuthStore } from "@/stores/auth-store";
import { usePolicyStore } from "@/stores/policy-store";
import { useSettingsStore } from "@/stores/settings-store";
import { isSettingsLoadSettled, onSettingsLoadSettled, readSettingsOwner } from "@/stores/settings-owner";
import { hasPendingMailto } from "@/lib/protocol-handlers/session";
import type { StartApp } from "@/stores/settings-state";

const START_PATHS: Record<Exclude<StartApp, "mail">, string> = {
  calendar: "/calendar",
  contacts: "/contacts",
  tasks: "/tasks",
};

/** Where Open at start sends the app root: null for Mail, or for an app that is not shown. */
export function startAppPath(startApp: StartApp, shown: BuiltInAppsShown): string | null {
  // A value this version does not know (synced from a newer one) is not in `shown` either.
  if (startApp === "mail" || !shown[startApp]) return null;
  return START_PATHS[startApp];
}

// Lite's static router adds a trailing slash (/login/).
const withoutTrailingSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/, "") : path) || "/";
const isSignInPath = (path: string) => path === "/login" || path.startsWith("/auth/");

// Module state, so it outlives a remount of the layout (a language switch).
let currentPath: string | null = null;
// On the app root as the page's first route or right after a sign-in on
// this page; never after a click on Mail (the rail links to "/").
let rootLanding = false;
// The mail page has replaced "/" with its folder's address (/mail/folder/...).
let mailAddressWritten = false;

/**
 * Settings > General > Open at start (#2164): the app root opens the chosen
 * app instead of Mail, on a fresh load and after signing in. A link with a
 * query or hash (a message, a shared item) and a mail link waiting for the
 * composer still open in Mail. Waits for the account's synced settings and
 * the admin policy, so a new browser follows the choice made elsewhere and an
 * app the admin turned off falls back to Mail.
 */
export function StartAppRedirect() {
  const router = useRouter();
  const pathname = withoutTrailingSlash(usePathname());
  const target = startAppPath(useSettingsStore((s) => s.startApp), useBuiltInAppsShown());
  const settingsSyncDisabled = useSettingsStore((s) => s.settingsSyncDisabled);
  const { settingsSyncEnabled, embeddedMode, isLoading: configLoading } = useConfig();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const client = useAuthStore((s) => s.client);
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const policySettled = usePolicyStore((s) => s.loaded || !s.fetching);
  const [settledLoads, setSettledLoads] = useState(0);

  useEffect(() => onSettingsLoadSettled(() => setSettledLoads((n) => n + 1)), []);

  // Before the effect below, which reads `rootLanding` for the same path, and
  // before the mail page's own effects, which take a waiting mail link.
  useEffect(() => {
    if (pathname === currentPath) return;
    const from = currentPath;
    currentPath = pathname;
    // The mail page writing its address for "/" is still the same landing.
    if (rootLanding && from === "/" && !mailAddressWritten && pathname.startsWith("/mail/")) {
      mailAddressWritten = true;
      return;
    }
    mailAddressWritten = false;
    rootLanding = pathname === "/" && (from === null || isSignInPath(from))
      && !window.location.search && !window.location.hash && !hasPendingMailto();
  }, [pathname]);

  useEffect(() => {
    if (!rootLanding) return;
    if (configLoading || !isAuthenticated || !client || !activeAccountId || !policySettled) return;
    // The local settings are another account's (or none) until this one's load is in.
    const syncOn = settingsSyncEnabled && !settingsSyncDisabled;
    if (syncOn && readSettingsOwner() !== activeAccountId && !isSettingsLoadSettled(activeAccountId)) return;
    rootLanding = false;
    if (target && !embeddedMode) router.replace(target);
  }, [pathname, target, settingsSyncEnabled, settingsSyncDisabled, embeddedMode, configLoading,
    isAuthenticated, client, activeAccountId, policySettled, settledLoads, router]);

  return null;
}
