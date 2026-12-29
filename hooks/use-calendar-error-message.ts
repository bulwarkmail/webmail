"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { participantLimitOf } from "@/lib/calendar-participants";
import { SchedulingDeniedError } from "@/lib/jmap/scheduling-error";
import { useTellingReason } from "@/hooks/use-telling-reason";
import { OtherAccountCalendarError } from "@/stores/calendar/routing";

/**
 * The message for a failed calendar change: why the server refused it when
 * that is something the user can act on, `fallback` otherwise.
 */
export function useCalendarErrorMessage(): (error: unknown, fallback: string) => string {
  const t = useTranslations("calendar.notifications");
  const say = useTellingReason();
  return useCallback((error: unknown, fallback: string) => {
    // The others can't be told: why, after what didn't work.
    if (error instanceof SchedulingDeniedError) {
      const what = fallback.replace(/[.。]\s*$/, "");
      const why = say(error.details ?? { code: "", description: error.reason });
      if (!why) return fallback;
      return /[\u3040-\u30ff\u4e00-\u9fff]$/.test(what) ? `${what}。${why}` : `${what}. ${why}`;
    }
    if (error instanceof OtherAccountCalendarError) return t("event_move_other_account");
    const max = participantLimitOf(error);
    return max === null ? fallback : t("participant_limit", { max });
  }, [t, say]);
}
