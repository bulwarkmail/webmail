"use client";

import { useCallback, useSyncExternalStore } from "react";
import { useWarmMailViewWhenIdle } from "@/hooks/use-prefetch-mail-view";
import type { LoginHandoff } from "./use-login-handoff";
import type { LoginConfig } from "./use-login-config";
import type { LoginFormState } from "./use-login-form-state";


const neverChanges = () => () => {};
const notHydrating = () => false;
const isHydrating = () => true;

/** The theme menu's choice, and whether the page is still drawing the server's skeleton. */
export function useLoginChrome(page: LoginHandoff & LoginConfig & LoginFormState) {
  const { configLoading, isMobileHandoff, setTheme, themeMenu } = page;
  const handleThemeSelect = useCallback((newTheme: "light" | "dark" | "system") => {
    setTheme(newTheme);
    themeMenu.closeContextMenu();
  }, [setTheme, themeMenu]);

  // The server HTML, and every visit until /api/config answers: the card's
  // shape, the same one signed-out visitors of the app pages get first. Also
  // the pass that hydrates that HTML, however far the config has got: this
  // page's Suspense boundary hydrates after the app around it, which may have
  // fetched the config by then, and drawing the form would throw the HTML away.
  const hydrating = useSyncExternalStore(neverChanges, notHydrating, isHydrating);
  useWarmMailViewWhenIdle(!isMobileHandoff && !configLoading && !hydrating);
  return { handleThemeSelect, hydrating };
}

export type LoginChrome = ReturnType<typeof useLoginChrome>;
