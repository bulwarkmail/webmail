"use client";

import { useTranslations } from "next-intl";
import { AppWindow, Columns2, ExternalLink, FolderOpen, Plus } from "@/components/icons";
import { MENU_BAR_ICONS } from "@/components/layout/menu-bar-icons";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import { useBuiltInAppsShown } from "@/hooks/use-built-in-apps-shown";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useMenuTarget } from "@/hooks/use-menu-target";
import type { AppCommand } from "@/lib/app-commands";
import { getPathPrefix } from "@/lib/browser-navigation";
import { leaveWhenAllowed } from "@/lib/leave-guard";
import { isProShellUp } from "@/lib/pro-shell";
import { runInApp } from "@/lib/run-in-app";
import { useProTabStore } from "@/stores/pro-tab-store";

/** An entry of the rail, as its menu needs it. */
export interface RailMenuEntry {
  /** A built-in app, where it is one: what it can create is in the menu too. */
  app?: string;
  open: () => void;
  /** Its address: another browser tab opens it. */
  href?: string;
  /** Tabs only: opens it and returns its tab, for "Open to the side". */
  openTab?: () => string | undefined;
}

const CREATE: Record<string, { command: AppCommand; label: string; icon: string }[]> = {
  mail: [{ command: "compose", label: "email_composer.new_message", icon: "file.newMessage" }],
  calendar: [
    { command: "new-event", label: "calendar.events.new_event", icon: "file.newEvent" },
    { command: "new-task", label: "calendar.events.new_task", icon: "file.newTask" },
  ],
  tasks: [{ command: "new-task", label: "calendar.events.new_task", icon: "file.newTask" }],
  contacts: [{ command: "new-contact", label: "contacts.create_new", icon: "file.newContact" }],
};

function openToSide(openTab: NonNullable<RailMenuEntry["openTab"]>): void {
  const here = useProTabStore.getState().focusedPaneId;
  const id = openTab();
  if (id) useProTabStore.getState().moveTabToPane(id, here === "main" ? "split" : "main");
}

/** The right-click menu of the rail's entries: spread `entry(…)` on each and draw `menu` once. */
export function useRailMenu(onManageApps: (() => void) | undefined) {
  const t = useTranslations();
  const { tasks: tasksApp } = useBuiltInAppsShown();
  const menu = useContextMenu<RailMenuEntry>();
  const entry = useMenuTarget(menu);
  const data = menu.contextMenu.data;
  const pick = (run: () => void) => () => { menu.closeContextMenu(); run(); };
  const tabs = isProShellUp();
  // With a Tasks app a new task is that one's.
  const create = (CREATE[data?.app ?? ""] ?? []).filter(({ command }) => !(data?.app === "calendar" && command === "new-task" && tasksApp));

  return {
    entry,
    menu: (
      <ContextMenu ref={menu.menuRef} isOpen={menu.contextMenu.isOpen} position={menu.contextMenu.position} onClose={menu.closeContextMenu}>
        {data && (
          <>
            <ContextMenuItem icon={tabs ? AppWindow : FolderOpen} label={t("files.open")} onClick={pick(data.open)} testId="rail-open" />
            {tabs && data.openTab && (
              <ContextMenuItem icon={Columns2} label={t("pro_tabs.open_to_side")} onClick={pick(() => openToSide(data.openTab!))} testId="rail-open-side" />
            )}
            {!tabs && data.href && (
              <ContextMenuItem
                icon={ExternalLink}
                label={t("pro_tabs.open_in_tab")}
                onClick={pick(() => { window.open(data.href!.startsWith("/") ? `${getPathPrefix()}${data.href}` : data.href, "_blank", "noopener,noreferrer"); })}
                testId="rail-open-tab"
              />
            )}
            {create.length > 0 && <ContextMenuSeparator />}
            {create.map(({ command, label, icon }) => (
              <ContextMenuItem
                key={command}
                icon={MENU_BAR_ICONS[icon]}
                label={t(label as Parameters<typeof t>[0])}
                onClick={pick(() => leaveWhenAllowed(() => runInApp(data.app as "mail", command)))}
                testId={`rail-${command}`}
              />
            ))}
            {!data.app && onManageApps && (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem icon={Plus} label={t("sidebar.add_app")} onClick={pick(onManageApps)} />
              </>
            )}
          </>
        )}
      </ContextMenu>
    ),
  };
}
