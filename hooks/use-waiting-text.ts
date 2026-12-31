import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import type { Waiting } from "@/lib/offline/offline-mode";

/** "3 unsent messages and 2 changes that weren't saved on the server", with only what there is. */
export function useWaitingText(): (waiting: Waiting) => string {
  const t = useTranslations("offline.waiting");
  const locale = useLocale();
  return useCallback(({ messages, changes }: Waiting) => new Intl.ListFormat(locale).format([
    ...(messages > 0 ? [t("messages", { count: messages })] : []),
    ...(changes > 0 ? [t("changes", { count: changes })] : []),
  ]), [t, locale]);
}
