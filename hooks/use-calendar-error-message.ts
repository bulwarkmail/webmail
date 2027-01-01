"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { participantLimitOf } from "@/lib/calendar-participants";
import { SchedulingDeniedError } from "@/lib/jmap/scheduling-error";
import { useTellingReason } from "@/hooks/use-telling-reason";
import { OtherAccountCalendarError } from "@/stores/calendar/routing";
import { CalendarMoveError } from "@/lib/jmap/calendar-move";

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
    if (error instanceof CalendarMoveError) {
      switch (error.code) {
        case "guests": return t("event_move_guests");
        case "invitation": return t("event_move_invitation");
        case "occurrence": return t("event_move_occurrence");
        case "readonly": return t("event_move_readonly");
        case "subscription": return t("event_move_subscription");
        case "birthday": return t("event_move_birthday");
        case "offline": return t("event_move_offline");
        case "already_exists": return t("event_move_already_exists");
        case "attachment_failed":
          return error.attachmentName
            ? t("event_move_attachment_failed", { name: error.attachmentName })
            : t("event_move_attachment_failed_generic");
        case "verification_failed": return t("event_move_verification_failed");
        case "delete_refused": return t("event_move_delete_refused");
        case "both_exist": return t("event_move_both_exist");
        case "create_uncertain": return t("event_move_create_uncertain");
        case "delete_uncertain": return t("event_move_delete_uncertain");
        case "not_found": return t("event_move_not_found");
      }
    }
    if (error instanceof OtherAccountCalendarError) return t("event_move_other_account");
    const max = participantLimitOf(error);
    return max === null ? fallback : t("participant_limit", { max });
  }, [t, say]);
}
