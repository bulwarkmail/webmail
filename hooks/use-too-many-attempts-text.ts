import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import { retryAfterMinutes } from "@/lib/jmap/core/upload-errors";

const HOUR_MS = 60 * 60_000;

/**
 * The line for a sign-in refused after too many tries, with when to try
 * again: in minutes up to an hour, else the time, with the date when that is
 * another day. `retryAt` (epoch ms) is null when the server didn't say.
 */
export function useTooManyAttemptsText(): (retryAt: number | null) => string {
  const t = useTranslations("login.error");
  const locale = useLocale();
  return useCallback((retryAt: number | null) => {
    if (retryAt === null) return t("too_many_attempts");
    const wait = retryAt - Date.now();
    if (wait <= HOUR_MS) return t("too_many_attempts_minutes", { minutes: retryAfterMinutes(wait) });
    const at = new Date(retryAt);
    const today = at.toDateString() === new Date().toDateString();
    return t("too_many_attempts_until", {
      time: at.toLocaleString(locale, { ...(today ? {} : { dateStyle: "medium" }), timeStyle: "short" }),
    });
  }, [t, locale]);
}
