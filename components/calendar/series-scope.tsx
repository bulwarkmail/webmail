"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import type { RecurrenceEditScope } from "@/components/calendar/recurrence-scope-dialog";
import type { CalendarEvent } from "@/lib/jmap/types";
import { cn } from "@/lib/cn";

type SeriesItem = "event" | "task";

const OPTIONS: Record<SeriesItem, { value: RecurrenceEditScope; label: string; save: string }[]> = {
  event: [
    { value: "this", label: "short_this_event", save: "save_this_event" },
    { value: "this_and_future", label: "short_following_events", save: "save_following_events" },
    { value: "all", label: "all_events", save: "save_all_events" },
  ],
  task: [
    { value: "this", label: "short_this_task", save: "save_this_task" },
    { value: "this_and_future", label: "short_following_tasks", save: "save_following_tasks" },
    { value: "all", label: "all_tasks", save: "save_all_tasks" },
  ],
};

export function isRecurringEvent(event: CalendarEvent): boolean {
  return (event.recurrenceRules?.length ?? 0) > 0 || event.recurrenceId != null;
}

/** What Save says for a scope: "Save this event". */
export function useSeriesSaveLabel(item: SeriesItem, scope: RecurrenceEditScope): string {
  const t = useTranslations("calendar.recurrence_scope");
  return t(OPTIONS[item].find((option) => option.value === scope)!.save);
}

/**
 * "Change applies to", above an editor's button row: which occurrences of the series
 * Save changes. Radios drawn as one bar, so the arrow keys move the choice.
 */
export function SeriesScopeField({ item, value, onChange, className }: {
  item: SeriesItem;
  value: RecurrenceEditScope;
  onChange: (scope: RecurrenceEditScope) => void;
  className?: string;
}) {
  const t = useTranslations("calendar.recurrence_scope");
  const id = useId();
  return (
    <div role="radiogroup" aria-labelledby={`${id}-label`} data-testid="series-scope" className={className}>
      <div id={`${id}-label`} className="mb-2 text-sm text-muted-foreground">{t("applies_to")}</div>
      <div className="flex overflow-hidden rounded-md border border-input">
        {OPTIONS[item].map((option, index) => (
          <label
            key={option.value}
            className={cn(
              "relative flex min-h-9 flex-auto cursor-pointer items-center justify-center px-2 py-1 text-center text-sm transition-colors max-md:min-h-11",
              "has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-ring",
              index > 0 && "border-s border-input",
              value === option.value ? "bg-primary/10 font-medium text-primary" : "text-foreground hover:bg-muted",
            )}
          >
            <input
              type="radio"
              name={`${id}-scope`}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            {t(option.label)}
          </label>
        ))}
      </div>
    </div>
  );
}
