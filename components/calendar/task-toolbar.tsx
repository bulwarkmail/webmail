"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/cn";
import { ArrowUpDown } from "@/components/icons";
import { ToolbarButton } from "@/components/ui/toolbar";
import { ContextMenu, ContextMenuCheckItem } from "@/components/ui/context-menu";
import { useContextMenu } from "@/hooks/use-context-menu";
import { PluginActions } from "@/components/plugins/plugin-actions";
import { useSettingsStore } from "@/stores/settings-store";
import type { TaskViewFilter } from "@/stores/task-store";
import type { TaskSortOrder } from "@/lib/task-order";

const SORT_ORDERS: TaskSortOrder[] = ["default", "manual"];

/** Sort order chooser ("Due date" / "My order") for the task list toolbar. */
export function TaskSortButton() {
  const t = useTranslations("calendar");
  const taskSortOrder = useSettingsStore((s) => s.taskSortOrder);
  const updateSetting = useSettingsStore((s) => s.updateSetting);
  const menu = useContextMenu<true>();

  return (
    <>
      <ToolbarButton
        label={t("tasks.sort_by")}
        active={menu.contextMenu.isOpen}
        aria-haspopup="menu"
        aria-expanded={menu.contextMenu.isOpen}
        data-testid="task-sort-button"
        onClick={(e) => {
          if (menu.contextMenu.isOpen) menu.closeContextMenu();
          else menu.openContextMenuFrom(e.currentTarget, true, "end");
        }}
      >
        <ArrowUpDown />
      </ToolbarButton>
      <ContextMenu
        ref={menu.menuRef}
        isOpen={menu.contextMenu.isOpen}
        position={menu.contextMenu.position}
        onClose={menu.closeContextMenu}
        label={t("tasks.sort_by")}
      >
        {SORT_ORDERS.map((order) => (
          <ContextMenuCheckItem
            key={order}
            kind="radio"
            checked={taskSortOrder === order}
            label={t(`tasks.sort_${order}`)}
            testId={`task-sort-${order}`}
            onClick={() => {
              menu.closeContextMenu();
              updateSetting("taskSortOrder", order);
            }}
          />
        ))}
      </ContextMenu>
    </>
  );
}

interface TaskToolbarProps {
  filter: TaskViewFilter;
  onFilterChange: (filter: TaskViewFilter) => void;
  /** The tasks the list shows, in order: what plugin buttons here act on. */
  taskIds?: string[];
  /** Icon-only plugin buttons (phones). */
  compact?: boolean;
}

const NO_IDS: string[] = [];

const FILTERS: TaskViewFilter[] = ["all", "pending", "completed", "overdue"];

export function TaskToolbar({
  filter,
  onFilterChange,
  taskIds = NO_IDS,
  compact,
}: TaskToolbarProps) {
  const t = useTranslations("calendar");
  const pluginContext = useMemo(() => ({ taskIds }), [taskIds]);

  return (
    <div data-app-bar="" className="flex items-center gap-2 px-4 min-h-14 box-content border-b border-border flex-wrap">
      <div className="flex border border-border rounded-md overflow-hidden">
        {FILTERS.map((f) => (
          <button
            key={f}
            onClick={() => onFilterChange(f)}
            className={cn(
              "px-3 py-1.5 text-xs font-medium transition-colors",
              f === filter
                ? "bg-primary text-primary-foreground"
                : "hover:bg-muted text-muted-foreground"
            )}
          >
            {t(`tasks.filter_${f}`)}
          </button>
        ))}
      </div>

      <div className="flex-1" />

      <TaskSortButton />

      {/* In the room the filters leave; the bar has no More, so those that
          don't fit go behind a ⋮ after them. */}
      <PluginActions surface="task-list-actions" context={pluginContext} compact={compact} fold foldMenu className="justify-end" />
    </div>
  );
}
