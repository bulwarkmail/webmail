"use client";

import { useTranslations } from "next-intl";
import type { CalendarEvent } from "@/lib/jmap/types";
import { getParticipantCount, userOrganizes } from "@/lib/calendar-participants";
import { useOfflineStore } from "@/lib/offline/state";
import { useAuthStore } from "@/stores/auth-store";
import { splitStoreId } from "@/stores/calendar/routing";

/** Says of an event with a change that waits, made offline for one, that the others hear of it only when it goes out. */
export function NotToldYet({ event, userEmails }: { event: CalendarEvent; userEmails: string[] }) {
  const t = useTranslations("calendar.telling");
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  const waits = useOfflineStore((s) => !!s.untoldEvents[event.localAccountId ?? activeAccountId ?? ""]
    ?.some((id) => id === event.baseEventId || id === (event.originalId ?? splitStoreId(event.id).rawId)));
  if (!waits || getParticipantCount(event) < 2) return null;
  return (
    <p className="ps-6.5 text-sm text-foreground" data-testid="event-not-told-yet">
      {t(userOrganizes(event, userEmails) ? "not_yet" : "not_yet_organizer")}
    </p>
  );
}
