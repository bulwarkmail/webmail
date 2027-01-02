"use client";

import { useCallback } from "react";
import { useTranslations } from "next-intl";
import { participantLimitOf } from "@/lib/calendar-participants";
import { SchedulingDeniedError } from "@/lib/jmap/scheduling-error";
import { useTellingReason } from "@/hooks/use-telling-reason";
import { OtherAccountCalendarError } from "@/stores/calendar/routing";
import { CalendarMoveError } from "@/lib/jmap/calendar-move-error";
import { jmapErrorType } from "@/lib/jmap/core/errors";

export interface CalendarErrorOptions {
  /** The task lives in a shared list with mayWriteOwn only (no mayWriteAll). */
  ownOnlyList?: boolean;
}

/**
 * The message for a failed calendar change: why the server refused it when
 * that is something the user can act on, `fallback` otherwise.
 */
export function useCalendarErrorMessage(): (error: unknown, fallback: string, options?: CalendarErrorOptions) => string {
  const t = useTranslations("calendar.notifications");
  const say = useTellingReason();
  return useCallback((error: unknown, fallback: string, options?: CalendarErrorOptions) => {
    // The others can't be told: why, after what didn't work.
    if (error instanceof SchedulingDeniedError) {
      const what = fallback.replace(/[.。]\s*$/, "");
      const why = say(error.details ?? { code: "", description: error.reason });
      if (!why) return fallback;
      return /[\u3040-\u30ff\u4e00-\u9fff]$/.test(what) ? `${what}。${why}` : `${what}. ${why}`;
    }
    if (error instanceof CalendarMoveError) {
      const prefix = error.kind === "task" ? "task_move_" : "event_move_";
      switch (error.code) {
        case "guests": return t("event_move_guests");
        case "invitation": return t("event_move_invitation");
        case "occurrence": return t("event_move_occurrence");
        case "readonly": return t("event_move_readonly");
        case "subscription": return t("event_move_subscription");
        case "birthday": return t("event_move_birthday");
        case "offline": return t(`${prefix}offline`);
        case "already_exists": return t(`${prefix}already_exists`);
        case "attachment_failed":
          return error.attachmentName
            ? t("event_move_attachment_failed", { name: error.attachmentName })
            : t("event_move_attachment_failed_generic");
        case "verification_failed": return t(`${prefix}verification_failed`);
        case "delete_refused": return t(`${prefix}delete_refused`);
        case "both_exist":
          return error.sourceCalendarName && error.destCalendarName
            ? t(`${prefix}both_exist_named`, { source: error.sourceCalendarName, dest: error.destCalendarName })
            : t(`${prefix}both_exist`);
        case "create_uncertain":
          return error.destCalendarName
            ? t(`${prefix}create_uncertain_named`, { dest: error.destCalendarName })
            : t(`${prefix}create_uncertain`);
        case "delete_uncertain": return t(`${prefix}delete_uncertain`);
        case "not_found": return t(`${prefix}not_found`);
        case "changed_elsewhere": return t(`${prefix}changed_elsewhere`);
        case "removed_elsewhere": return t(`${prefix}removed_elsewhere`);
        case "custom_timezone": return t("event_move_custom_timezone");
        case "private_in_shared": return t("event_move_private_in_shared");
      }
    }
    if (error instanceof OtherAccountCalendarError) return t("event_move_other_account");
    if (options?.ownOnlyList && jmapErrorType(error) === "forbidden") return t("task_own_only");
    const max = participantLimitOf(error);
    return max === null ? fallback : t("participant_limit", { max });
  }, [t, say]);
}
