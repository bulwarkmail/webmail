"use client";

import { useTranslations } from "next-intl";
import { CalendarClock } from "@/components/icons";
import { ContextMenuCheckItem, ContextMenuSubMenu } from "@/components/ui/context-menu";
import { BIRTHDAY_CALENDAR_ID } from "@/lib/birthday-calendar";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { Calendar } from "@/lib/jmap/types";
import { useCalendarStore } from "@/stores/calendar-store";
import { toast } from "@/stores/toast-store";

const CHOICES = ["all", "attending", "none"] as const satisfies ReadonlyArray<Calendar["includeInAvailability"]>;

/**
 * "Count in my availability" in a calendar's menu: which of its events make
 * the user busy for others (`includeInAvailability`). Stalwart keeps it for
 * each user, so on a shared calendar it changes nothing for anyone else and
 * needs no write access.
 */
export function CalendarAvailabilityMenu({ calendar, client, onDone }: {
  calendar: Calendar;
  client: IJMAPClient | null | undefined;
  onDone: () => void;
}) {
  const t = useTranslations("calendar.management");
  const updateCalendar = useCalendarStore((s) => s.updateCalendar);
  // Task lists hold no events, and the birthday calendar isn't on the server.
  if (!client || !calendar.includeInAvailability || calendar.isTasksOnly || calendar.id === BIRTHDAY_CALENDAR_ID) return null;

  const choose = async (includeInAvailability: Calendar["includeInAvailability"]) => {
    onDone();
    if (includeInAvailability === calendar.includeInAvailability) return;
    try {
      await updateCalendar(client, calendar.id, { includeInAvailability });
      toast.success(t("calendar_updated"));
    } catch {
      toast.error(t("error_update"));
    }
  };

  return (
    <ContextMenuSubMenu icon={CalendarClock} label={t("availability.label")} testId="calendar-availability">
      {CHOICES.map((choice) => (
        <ContextMenuCheckItem
          key={choice}
          kind="radio"
          label={t(`availability.${choice}`)}
          checked={calendar.includeInAvailability === choice}
          onClick={() => void choose(choice)}
        />
      ))}
    </ContextMenuSubMenu>
  );
}
