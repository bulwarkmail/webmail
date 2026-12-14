"use client";

import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { useDesktopPolicy } from "@/lib/desktop/policy";
import { useState, useEffect } from "react";
import { cancelBrowserSignIn } from "@/lib/desktop/browser-sign-in";
import { changeConnectionAvailable } from "@/lib/desktop/change-connection";

/** The router, the page's translations, the device's policy and the desktop app's notices. */
export function useLoginShell() {
  const router = useRouter();
  const t = useTranslations("login");
  const tSidebar = useTranslations("sidebar");
  const tDesktop = useTranslations("desktop_sign_in");
  const tBrowser = useTranslations("desktop_browser_sign_in");
  const tAccessibilityPanel = useTranslations("accessibility_panel");
  const tDesktopPolicy = useTranslations("desktop_policy");
  const desktopPolicy = useDesktopPolicy();
  // Only the desktop build sets these; a browser never shows them.
  const [desktopNotice, setDesktopNotice] = useState<string | null>(null);
  const [desktopWaiting, setDesktopWaiting] = useState(false);
  // Leaving the page ends a sign-in it's waiting for: the verifier goes with it.
  useEffect(() => () => cancelBrowserSignIn(), []);
  const tSessionLimits = useTranslations("session_limits");
  const tOffline = useTranslations("offline");
  const tOfflineWipe = useTranslations("offlineWipe");
  const tTheme = useTranslations("settings.appearance.theme");
  const tLogin = useTranslations("uxs_login");
  const tLoginA11y = useTranslations("login_a11y");
  const tP3 = useTranslations("ux_p3_settings");
  const tCommonP3 = useTranslations("common");
  // Read after mount: the bridge isn't there during the server render.
  const [orgLinkOffered, setOrgLinkOffered] = useState(false);
  useEffect(() => setOrgLinkOffered(changeConnectionAvailable()), []);
  return { router, t, tSidebar, tDesktop, tBrowser, tAccessibilityPanel, tDesktopPolicy, desktopPolicy, desktopNotice, setDesktopNotice, desktopWaiting, setDesktopWaiting, tSessionLimits, tOffline, tOfflineWipe, tTheme, tLogin, tLoginA11y, tP3, tCommonP3, orgLinkOffered, setOrgLinkOffered };
}

export type LoginShell = ReturnType<typeof useLoginShell>;
