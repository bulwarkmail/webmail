"use client";

import { useId, useLayoutEffect, useMemo, useRef, type Ref } from "react";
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
 * Save pressed in the moment the choice appears. A typed time counts only as its field is
 * left, which the press on Save (or Ctrl+Enter) does itself: nobody has seen the choice
 * then. That press only shows it and puts the focus on it, the next one saves.
 */
export function useScopeSeen(scoped: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const drawn = useRef(scoped);
  const drawnAtPress = useRef<boolean | null>(null);
  useLayoutEffect(() => {
    drawn.current = scoped;
  });
  return useMemo(() => ({
    ref,
    press: () => { drawnAtPress.current = drawn.current; },
    /** Whether the press goes on to save. */
    counts: (): boolean => {
      const appeared = drawnAtPress.current === false && drawn.current;
      drawnAtPress.current = null;
      if (appeared) ref.current?.querySelector<HTMLInputElement>("input:checked")?.focus();
      return !appeared;
    },
  }), []);
}

/**
 * "Change applies to", above an editor's button row: which occurrences of the series
 * Save changes. Radios drawn as one bar, so the arrow keys move the choice.
 */
export function SeriesScopeField({ item, value, onChange, disabledScopes, className, ref }: {
  item: SeriesItem;
  value: RecurrenceEditScope;
  onChange: (scope: RecurrenceEditScope) => void;
  disabledScopes?: readonly RecurrenceEditScope[];
  className?: string;
  ref?: Ref<HTMLDivElement>;
}) {
  const t = useTranslations("calendar.recurrence_scope");
  const id = useId();
  return (
    <div ref={ref} role="radiogroup" aria-labelledby={`${id}-label`} data-testid="series-scope" className={className}>
      <div id={`${id}-label`} className="mb-2 text-sm text-muted-foreground">{t("applies_to")}</div>
      <div className="flex overflow-hidden rounded-md border border-input">
        {OPTIONS[item].map((option, index) => {
          const disabled = !!disabledScopes?.includes(option.value);
          return (
            <label
              key={option.value}
              aria-disabled={disabled || undefined}
              className={cn(
                "relative flex min-h-9 flex-auto items-center justify-center px-2 py-1 text-center text-sm transition-colors max-md:min-h-11",
                "has-[:focus-visible]:outline-2 has-[:focus-visible]:-outline-offset-2 has-[:focus-visible]:outline-ring",
                index > 0 && "border-s border-input",
                disabled
                  ? "cursor-not-allowed text-muted-foreground/50 bg-muted/30"
                  : value === option.value
                    ? "cursor-pointer bg-primary/10 font-medium text-primary"
                    : "cursor-pointer text-foreground hover:bg-muted",
              )}
            >
              <input
                type="radio"
                name={`${id}-scope`}
                value={option.value}
                checked={value === option.value}
                disabled={disabled}
                onChange={() => { if (!disabled) onChange(option.value); }}
                className="sr-only"
              />
              {t(option.label)}
            </label>
          );
        })}
      </div>
    </div>
  );
}
