"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Minus, Plus } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { getDesktopBridge } from "@/lib/desktop/bridge";
import { askAndChangeConnection, changeConnectionAllowed } from "@/lib/desktop/change-connection";
import { hasDesktopWindows } from "@/lib/popout/support";
import { menuBarAvailable, useMenuBarPinned } from "@/lib/desktop/menu-bar";
import { setDesktopPref, useComposeInWindow, useDesktopPrefs } from "@/lib/desktop/preferences";
import { SettingItem, SettingsSection, ToggleSwitch } from "./settings-section";

/** How the desktop app's windows behave. Only there: a browser has nothing to set. */
export function DesktopWindowSettings() {
  const t = useTranslations("desktopUi.settings");
  const prefs = useDesktopPrefs();
  const composeInWindow = useComposeInWindow();
  const [shown, setShown] = useState(false);
  useEffect(() => setShown(hasDesktopWindows()), []);
  if (!shown) return null;
  return (
    <SettingsSection id="desktop-windows" title={t("title")}>
      <SettingItem label={t("double_click_label")} description={t("double_click_description")}>
        <ToggleSwitch checked={prefs.openOnDoubleClick} onChange={(checked) => setDesktopPref("openOnDoubleClick", checked)} />
      </SettingItem>
      <SettingItem label={t("compose_window_label")} description={t("compose_window_description")} locked={composeInWindow.locked}>
        <ToggleSwitch
          checked={composeInWindow.on}
          onChange={(checked) => setDesktopPref("composeInWindow", checked)}
          testId="desktop-compose-in-window"
        />
      </SettingItem>
      <SettingItem label={t("restore_label")} description={t("restore_description")}>
        <ToggleSwitch checked={prefs.restoreWindows} onChange={(checked) => setDesktopPref("restoreWindows", checked)} />
      </SettingItem>
      <MenuBarSetting />
      <ZoomSetting />
    </SettingsSection>
  );
}

/** "Always show the menu bar", as in the View menu. Windows and Linux: macOS has the system's. */
function MenuBarSetting() {
  const t = useTranslations("desktopMenuBar");
  const [available, setAvailable] = useState(false);
  const [pinned, setPinned] = useMenuBarPinned();
  useEffect(() => setAvailable(menuBarAvailable()), []);
  if (!available) return null;
  return (
    <SettingItem label={t("always_show_label")} description={t("always_show_description")}>
      <ToggleSwitch checked={pinned} onChange={setPinned} />
    </SettingItem>
  );
}

/** The windows' zoom, as in the View menu. Read again when it changed there. */
function ZoomSetting() {
  const t = useTranslations("desktopUi");
  const zoom = getDesktopBridge()?.menu?.zoom;
  const [level, setLevel] = useState<number | null>(null);
  useEffect(() => {
    if (!zoom) return;
    let stale = false;
    const read = () => void zoom.level().then((next) => { if (!stale) setLevel(next); }, () => {});
    read();
    window.addEventListener("resize", read);
    return () => {
      stale = true;
      window.removeEventListener("resize", read);
    };
  }, [zoom]);
  if (!zoom || level === null) return null;
  const step = (by: 1 | -1 | 0) => void zoom.step(by).then(setLevel, () => {});
  return (
    <SettingItem label={t("settings.zoom_label")} description={t("settings.zoom_description")}>
      <div className="flex items-center gap-1">
        {level !== 100 && <Button variant="ghost" size="sm" onClick={() => step(0)}>{t("menu.zoom_reset")}</Button>}
        <IconButton label={t("menu.zoom_out")} onClick={() => step(-1)}><Minus /></IconButton>
        <span className="w-12 text-center text-sm tabular-nums" aria-live="polite">{level}%</span>
        <IconButton label={t("menu.zoom_in")} onClick={() => step(1)}><Plus /></IconButton>
      </div>
    </SettingItem>
  );
}

/** File > Change connection…, which asks first and restarts the app. Not there while a policy forces the connection. */
export function ConnectionSetting() {
  const t = useTranslations("desktopUi");
  const tAsk = useTranslations("ux_p3_settings.connection");
  const tCommon = useTranslations("common");
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    let stale = false;
    void changeConnectionAllowed().then((next) => { if (!stale) setAllowed(next); });
    return () => { stale = true; };
  }, []);
  if (!allowed) return null;
  return (
    <SettingItem label={t("settings.connection_label")} description={t("settings.connection_description")}>
      <Button
        variant="outline"
        size="sm"
        onClick={() => void askAndChangeConnection({ title: tAsk("title"), message: tAsk("message"), confirm: tAsk("confirm"), cancel: tCommon("cancel") })}
      >
        {t("menu.switch_connection")}
      </Button>
    </SettingItem>
  );
}
