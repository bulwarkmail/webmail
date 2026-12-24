"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { copyWithToast } from "@/lib/clipboard";
import { findMeetingLink } from "@/lib/event-links";
import type { CalendarEvent } from "@/lib/jmap/types";

/** Copy title and Copy meeting link, for every menu of an event. */
export function useCopyEvent() {
  const t = useTranslations("calendar");
  return useMemo(() => ({
    copyTitle: (event: CalendarEvent) => copyWithToast(event.title || "", { copied: t("notifications.title_copied"), failed: t("notifications.event_error") }),
    copyMeetingLink: async (event: CalendarEvent) => {
      const uri = findMeetingLink(event)?.uri;
      if (uri) await copyWithToast(uri, { copied: t("notifications.link_copied"), failed: t("notifications.event_error") });
    },
  }), [t]);
}
