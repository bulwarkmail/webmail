"use client";

import { useTranslations } from "next-intl";
import { Folder, Keyboard, LayoutGrid, LogOut, Menu, PanelRight, Plus, Rows3, Shield, SquarePen, Type, Upload } from "@/components/icons";
import { MENU_BAR_ICONS } from "@/components/layout/window-menu-bar";
import {
  ContextMenu, ContextMenuCheckItem, ContextMenuItem, ContextMenuSeparator, ContextMenuSubMenu,
} from "@/components/ui/context-menu";
import { IconButton } from "@/components/ui/icon-button";
import { useBuiltInAppsShown } from "@/hooks/use-built-in-apps-shown";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useStalwartAdmin } from "@/hooks/use-stalwart-admin";
import { FONT_SIZES } from "@/lib/accessibility-settings";
import { openKeyboardShortcuts, parkAppCommand, requestAppCommand, type AppCommand } from "@/lib/app-commands";
import { getPathPrefix } from "@/lib/browser-navigation";
import { cn } from "@/lib/cn";
import { DENSITIES } from "@/lib/density";
import { leaveWhenAllowed } from "@/lib/leave-guard";
import { useAccountStore } from "@/stores/account-store";
import { useAuthStore } from "@/stores/auth-store";
import { openMailImport } from "@/stores/mail-transfer-store";
import { usePolicyStore } from "@/stores/policy-store";
import { useProTabStore, type ProAppTabKind } from "@/stores/pro-tab-store";
import type { MailLayout, SettingsState } from "@/stores/settings-state";
import { useSettingsStore } from "@/stores/settings-store";

/** Runs a command of an app in its tab, or leaves it for the app to run once it has loaded. */
function runInApp(kind: ProAppTabKind, command: AppCommand): void {
  useProTabStore.getState().openTab(kind);
  // After the tab came to the front: an app behind another doesn't take every command.
  setTimeout(() => { if (!requestAppCommand(command)) parkAppCommand(command); });
}

const LAYOUT_LABELS = {
  split: "settings.email_behavior.mail_layout.split", horizontal: "settings.email_behavior.mail_layout.horizontal",
  wide: "shell_bars.layout_wide", focus: "settings.email_behavior.mail_layout.focus",
} as const satisfies Record<MailLayout, string>;
const DENSITY_LABELS = {
  "extra-compact": "extra_compact", compact: "compact", regular: "regular", "regular-no-avatars": "regular_no_avatars", comfortable: "comfortable",
} as const;

/** The menu at the end of the bar above the tabs: what the desktop app has in its menu bar, as far as it works in a browser. */
export function AppMenu({ className }: { className?: string }) {
  const t = useTranslations();
  const { contextMenu, openContextMenuFrom, closeContextMenu, menuRef } = useContextMenu<true>();
  const { mailLayout, listColumns, density, fontSize, showFolderTotalCount, sidebarAccountSwitcher, updateSetting } = useSettingsStore();
  const { isSettingLocked, isSettingHidden, isFeatureEnabled } = usePolicyStore();
  const client = useAuthStore((s) => s.client);
  const tasksOn = useSettingsStore((s) => s.enableCalendarTasks) && isFeatureEnabled("calendarTasksEnabled");
  const apps = useBuiltInAppsShown();
  const isAdmin = useStalwartAdmin();
  const severalAccounts = useAccountStore((s) => s.accounts.length > 1);

  const pick = (run: () => void) => () => { closeContextMenu(); run(); };
  const go = (kind: ProAppTabKind) => pick(() => useProTabStore.getState().openTab(kind));
  const choice = <K extends keyof SettingsState>(key: K, value: SettingsState[K], label: string, checked: boolean, kind: "radio" | "checkbox" = "radio") => (
    <ContextMenuCheckItem
      key={`${key}:${String(value)}`}
      kind={kind}
      label={label}
      checked={checked}
      disabled={isSettingLocked(key)}
      onClick={pick(() => updateSetting(key, value))}
    />
  );

  return (
    <>
      <IconButton
        label={t("shell_bars.app_menu")}
        data-app-menu-button=""
        aria-haspopup="menu"
        aria-expanded={contextMenu.isOpen}
        onClick={(e) => (contextMenu.isOpen ? closeContextMenu() : openContextMenuFrom(e.currentTarget, true, "end"))}
        className={cn("h-9 w-9 shrink-0 text-muted-foreground", className)}
      >
        <Menu className="h-5 w-5" />
      </IconButton>
      <ContextMenu ref={menuRef} isOpen={contextMenu.isOpen} position={contextMenu.position} onClose={closeContextMenu} label={t("shell_bars.app_menu")}>
        <ContextMenuSubMenu icon={Plus} label={t("shell_bars.new")} testId="app-menu-new">
          <ContextMenuItem icon={SquarePen} label={t("email_composer.new_message")} onClick={pick(() => { if (!requestAppCommand("compose")) runInApp("mail", "compose"); })} />
          {apps.calendar && <ContextMenuItem icon={MENU_BAR_ICONS["file.newEvent"]} label={t("calendar.events.new_event")} onClick={pick(() => runInApp("calendar", "new-event"))} />}
          {/* The Calendar tab answers this one wherever it is, so the editor opens there and not twice. */}
          {apps.calendar && tasksOn && <ContextMenuItem icon={MENU_BAR_ICONS["file.newTask"]} label={t("calendar.events.new_task")} onClick={pick(() => runInApp("calendar", "new-task"))} />}
          {apps.contacts && <ContextMenuItem icon={MENU_BAR_ICONS["file.newContact"]} label={t("contacts.create_new")} onClick={pick(() => runInApp("contacts", "new-contact"))} />}
        </ContextMenuSubMenu>
        <ContextMenuItem icon={Upload} label={t("mail_import.menu_import")} onClick={pick(() => openMailImport())} />
        <ContextMenuSeparator />
        <ContextMenuSubMenu icon={LayoutGrid} label={t("shell_bars.go_to")} testId="app-menu-go">
          <ContextMenuItem icon={MENU_BAR_ICONS["go.mail"]} label={t("sidebar.mail")} onClick={go("mail")} />
          {apps.calendar && <ContextMenuItem icon={MENU_BAR_ICONS["go.calendar"]} label={t("sidebar.calendar")} onClick={go("calendar")} />}
          {apps.tasks && <ContextMenuItem icon={MENU_BAR_ICONS["file.newTask"]} label={t("sidebar.tasks")} onClick={go("tasks")} />}
          {apps.contacts && <ContextMenuItem icon={MENU_BAR_ICONS["go.contacts"]} label={t("sidebar.contacts")} onClick={go("contacts")} />}
          {client?.supportsFiles() && isFeatureEnabled("filesEnabled") && <ContextMenuItem icon={MENU_BAR_ICONS["go.files"]} label={t("sidebar.files")} onClick={go("files")} />}
          {/* Outside the [locale] tree: a load of its own. */}
          {isAdmin && (
            <ContextMenuItem
              icon={Shield}
              label={t("sidebar.admin")}
              onClick={pick(() => leaveWhenAllowed(() => window.location.assign(`${getPathPrefix()}/admin`)))}
            />
          )}
        </ContextMenuSubMenu>
        <ContextMenuSeparator />
        {!isSettingHidden("mailLayout") && (
          <ContextMenuSubMenu icon={PanelRight} label={t("settings.email_behavior.mail_layout.label")} testId="app-menu-layout">
            {(Object.keys(LAYOUT_LABELS) as MailLayout[]).map((value) => choice("mailLayout", value, t(LAYOUT_LABELS[value]), mailLayout === value))}
            <ContextMenuSeparator />
            {choice("listColumns", false, t("shell_bars.cards"), !listColumns)}
            {choice("listColumns", true, t("shell_bars.table"), listColumns)}
          </ContextMenuSubMenu>
        )}
        <ContextMenuSubMenu icon={Folder} label={t("sidebar.folders")} testId="app-menu-folders">
          {choice("showFolderTotalCount", !showFolderTotalCount, t("settings.appearance.show_folder_total_count.label"), showFolderTotalCount, "checkbox")}
          {choice("sidebarAccountSwitcher", !sidebarAccountSwitcher, t("settings.appearance.sidebar_account_switcher.label"), sidebarAccountSwitcher, "checkbox")}
        </ContextMenuSubMenu>
        {!isSettingHidden("density") && (
          <ContextMenuSubMenu icon={Rows3} label={t("settings.appearance.list_density.label")} testId="app-menu-density">
            {DENSITIES.map((value) => choice("density", value, t(`settings.appearance.list_density.${DENSITY_LABELS[value]}`), density === value))}
          </ContextMenuSubMenu>
        )}
        {!isSettingHidden("fontSize") && (
          <ContextMenuSubMenu icon={Type} label={t("settings.accessibility.text_size.label")} testId="app-menu-text-size">
            {FONT_SIZES.map((value) => choice("fontSize", value, t(`settings.accessibility.text_size.${value}`), fontSize === value))}
          </ContextMenuSubMenu>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem icon={MENU_BAR_ICONS["file.settings"]} label={t("sidebar.settings")} onClick={go("settings")} />
        <ContextMenuItem icon={Keyboard} label={t("sidebar.keyboard_shortcuts")} onClick={pick(openKeyboardShortcuts)} />
        <ContextMenuSeparator />
        <ContextMenuItem icon={LogOut} label={t("sidebar.sign_out")} onClick={pick(() => { void useAuthStore.getState().logout(); })} />
        {severalAccounts && <ContextMenuItem icon={LogOut} label={t("sidebar.sign_out_all")} onClick={pick(() => { void useAuthStore.getState().logoutAll(); })} />}
      </ContextMenu>
    </>
  );
}
