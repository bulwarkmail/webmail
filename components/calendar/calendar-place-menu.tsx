"use client";

import { useTranslations } from "next-intl";
import { CalendarPlus, CheckCircle2, Circle, ClockExclamation, ListCheck, Plus, RefreshCw, Rss, Upload, type AppIcon } from "@/components/icons";
import { ContextMenu, ContextMenuCheckItem, ContextMenuItem, ContextMenuSeparator } from "@/components/ui/context-menu";
import type { CalendarPage } from "@/components/calendar/use-calendar-page";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useMenuTarget } from "@/hooks/use-menu-target";
import type { TaskViewFilter } from "@/stores/task-store";

/** The task list's filters, in the sidebar's order. */
export const TASK_FILTERS: { filter: TaskViewFilter; icon: AppIcon }[] = [
  { filter: "all", icon: ListCheck },
  { filter: "pending", icon: Circle },
  { filter: "overdue", icon: ClockExclamation },
  { filter: "completed", icon: CheckCircle2 },
];

/**
 * The menu of a place that is about no single event or task: the sidebar's headings and
 * empty space, and the space below the tasks. What the toolbar and the sidebar offer there.
 */
export function useCalendarPlaceMenu(page: CalendarPage, place: "sidebar" | "tasks") {
  const { t, client, demoMode, canSubscribe, setNarrowSidebarOpen } = page.shell;
  const { tMgmt, setShowCreateCalendar, setShowSubscriptionModal, setShowImportModal } = page.editors;
  const { openCreateForView, createLabel, canCreateEvents, writableTaskCalendars } = page.create;
  const { taskStore } = page.data;
  const { refreshCalendar } = page.refresh;
  const tCommon = useTranslations("common");
  const menu = useContextMenu<null>();
  const { area } = useMenuTarget(menu);
  const pick = (run: () => void) => () => { menu.closeContextMenu(); setNarrowSidebarOpen(false); run(); };
  const inTasks = page.mode.normalizedViewMode === "tasks";
  const inSidebar = place === "sidebar";

  return {
    area: area(null),
    menu: (
      <ContextMenu ref={menu.menuRef} isOpen={menu.contextMenu.isOpen} position={menu.contextMenu.position} onClose={menu.closeContextMenu}>
        {(inTasks ? writableTaskCalendars.length > 0 : canCreateEvents) && (
          <ContextMenuItem icon={inTasks ? ListCheck : CalendarPlus} label={createLabel} onClick={pick(openCreateForView)} testId="place-create" />
        )}
        {inTasks && (
          <>
            <ContextMenuSeparator />
            {TASK_FILTERS.map(({ filter, icon }) => (
              <ContextMenuCheckItem
                key={filter}
                kind="radio"
                icon={icon}
                label={t(`tasks.filter_${filter}`)}
                checked={taskStore.filter === filter}
                onClick={pick(() => taskStore.setFilter(filter))}
              />
            ))}
          </>
        )}
        {inSidebar && !inTasks && (
          <>
            {client && <ContextMenuItem icon={Plus} label={tMgmt("add_calendar")} onClick={pick(() => setShowCreateCalendar(true))} testId="place-add-calendar" />}
            <ContextMenuSeparator />
            {canSubscribe && <ContextMenuItem icon={Rss} label={t("toolbar.subscribe")} onClick={pick(() => setShowSubscriptionModal(true))} />}
            {!demoMode && <ContextMenuItem icon={Upload} label={t("toolbar.import")} onClick={pick(() => setShowImportModal(true))} />}
          </>
        )}
        {inTasks && <ContextMenuSeparator />}
        <ContextMenuItem icon={RefreshCw} label={tCommon("refresh")} onClick={pick(() => { void refreshCalendar(); })} />
      </ContextMenu>
    ),
  };
}
