"use client";

import { Clock } from "@/components/icons";
import { format, isSameDay } from "date-fns";
import { durationMinutes as eventMinutes } from "@/lib/calendar-duration";
import { getEventDisplayEndDate, getEventEndDate, getEventStartDate } from "@/lib/calendar-utils";
import { eventZonedTimes, zonedTimesText } from "@/lib/event-time-zone";
import type { CalendarEvent } from "@/lib/jmap/types";
import type { EventForm } from "./event-modal";

/** "1 hr 30 min", "1 Std. 30 Min.": the language's own short units (pim-p2-19). */
function formatDurationDisplay(minutes: number, locale: string): string {
  const unit = (value: number, name: "hour" | "minute") => {
    try {
      return new Intl.NumberFormat(locale, { style: "unit", unit: name, unitDisplay: "short" }).format(value);
    } catch {
      return `${value}${name === "hour" ? "h" : "min"}`;
    }
  };
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return unit(m, "minute");
  if (m === 0) return unit(h, "hour");
  return `${unit(h, "hour")} ${unit(m, "minute")}`;
}

type DateDisplay = Pick<EventForm["display"],
  "t" | "tEvent" | "locale" | "timeDisplayFmt" | "formatEventDate" | "formatDateRangeLabel"
>;

export function EventDateTime({ event, display }: { event: CalendarEvent; display: DateDisplay }) {
  const { t, tEvent, locale, timeDisplayFmt, formatEventDate, formatDateRangeLabel } = display;
  const formatTime = (date: Date) => format(date, timeDisplayFmt);
  const startDate = getEventStartDate(event);
  const durationMinutes = eventMinutes(event.duration);
  const endDate = getEventEndDate(event);
  const displayEndDate = getEventDisplayEndDate(event);
  const isMultiDay = !isSameDay(startDate, displayEndDate);
  // An event on another zone's clock shows its own times too (pim-2).
  const zoned = eventZonedTimes(event, startDate, endDate);
  const zonedText = zoned
    ? zonedTimesText(zoned, startDate, endDate, timeDisplayFmt, locale)
    : null;
  return (
    <div className="flex items-start gap-2.5">
      <Clock className="w-4 h-4 text-muted-foreground mt-0.5 flex-shrink-0" />
      <div className="text-sm">
        {isMultiDay ? (
          event.showWithoutTime ? (
            <>
              {/* One range as the language writes it (pim-13). */}
              <div className="font-medium text-foreground">
                {formatDateRangeLabel(startDate, displayEndDate, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}
              </div>
              <div className="text-muted-foreground">{t("events.all_day")}</div>
            </>
          ) : (
            <>
              <div className="font-medium text-foreground">
                {formatEventDate(startDate)}
                <span className="ms-1.5 font-normal text-muted-foreground">
                  {formatTime(startDate)}
                </span>
              </div>
              <div className="font-medium text-foreground">
                {formatEventDate(endDate)}
                <span className="ms-1.5 font-normal text-muted-foreground">
                  {formatTime(endDate)}
                </span>
              </div>
              <div className="text-muted-foreground text-xs">
                ({formatDurationDisplay(durationMinutes, locale)})
              </div>
              {zoned && zonedText && (
                <div className="text-muted-foreground text-xs" data-testid="event-zone-times">
                  {tEvent("zone_only", { times: zonedText.times, zone: zoned.zone })}
                </div>
              )}
            </>
          )
        ) : (
          <>
            <span className="font-medium text-foreground">
              {formatEventDate(startDate)}
            </span>
            {event.showWithoutTime ? (
              <span className="text-muted-foreground ms-1.5">{t("events.all_day")}</span>
            ) : zoned && zonedText ? (
              <div className="text-muted-foreground" data-testid="event-zone-times">
                {tEvent("zone_times", { times: zonedText.times, zone: zoned.zone, local: zonedText.local })}
              </div>
            ) : (
              <div className="text-muted-foreground">
                <bdi dir="ltr">{formatTime(startDate)} – {formatTime(endDate)}</bdi>
                <span className="ms-1.5 text-xs">({formatDurationDisplay(durationMinutes, locale)})</span>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
