"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { SidebarItem } from "@/components/layout/sidebar/sidebar-parts";
import { cn } from "@/lib/cn";
import type { CalendarTask } from "@/lib/jmap/types";
import type { TaskViewFilter } from "@/stores/task-store";
import { TASK_FILTERS } from "@/components/calendar/calendar-place-menu";
import { filterTasksForList } from "@/components/calendar/task-list-view";

interface TasksSidebarFiltersProps {
  tasks: CalendarTask[];
  /** Task lists the user unticked: their tasks count nowhere, as they show nowhere. */
  hiddenTaskListIds: string[];
  filter: TaskViewFilter;
  onFilterChange: (filter: TaskViewFilter) => void;
}

/**
 * The Tasks app's sidebar entries (#1698): the task list's filters as
 * places, each with the number of tasks it lists.
 */
export function TasksSidebarFilters({ tasks, hiddenTaskListIds, filter, onFilterChange }: TasksSidebarFiltersProps) {
  const t = useTranslations("calendar");
  const counts = useMemo(() => {
    const result = {} as Record<TaskViewFilter, number>;
    for (const { filter: f } of TASK_FILTERS) result[f] = filterTasksForList(tasks, hiddenTaskListIds, f).length;
    return result;
  }, [tasks, hiddenTaskListIds]);

  return (
    <nav aria-label={t("tasks.label")} data-testid="tasks-sidebar-filters">
      {TASK_FILTERS.map(({ filter: f, icon: Icon }) => (
        <SidebarItem
          key={f}
          icon={<Icon className={cn(f === "overdue" && counts[f] > 0 && f !== filter && "text-destructive")} />}
          label={t(`tasks.filter_${f}`)}
          count={counts[f] || undefined}
          countUrgent={f === "overdue"}
          isSelected={f === filter}
          current="true"
          onSelect={() => onFilterChange(f)}
          reserveMenuSpace
        />
      ))}
    </nav>
  );
}
