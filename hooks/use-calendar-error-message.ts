"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { participantLimitOf } from "@/lib/calendar-participants";
import { SchedulingDeniedError } from "@/lib/jmap/scheduling-error";

/**
 * The message for a failed calendar change: why the server refused it when
 * that is something the user can act on, `fallback` otherwise.
 */
export function useCalendarErrorMessage(): (error: unknown, fallback: string) => string {
  const t = useTranslations("calendar.notifications");
  return useCallback((error: unknown, fallback: string) => {
    // The others can't be told: the server's reason, in its own words.
    if (error instanceof SchedulingDeniedError) return `${fallback.replace(/[.。]\s*$/, "")}: ${error.reason}`;
    const max = participantLimitOf(error);
    return max === null ? fallback : t("participant_limit", { max });
  }, [t]);
}
