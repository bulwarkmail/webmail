import { format, addDays } from "date-fns";
import type { CalendarEvent } from "@/lib/jmap/types";
import { formatTimedDuration, parseDurationParts } from "@/lib/calendar-duration";
import { compareWall, zoneWallDurationMs } from "@/lib/event-time-zone";
import { fromWallClock, getWallClock, type WallClock } from "@/lib/timezone";
import { endInstant } from "@/lib/calendar-zoned-time";
import { contactKeywordNames } from "@/lib/contacts/keywords";
import { shiftWallClock } from "@/lib/calendar-event-time";

/**
 * When an event's start is edited, the end moves with it to keep the same
 * length, counted on the clock in `zone` as a save counts it (see
 * timedFormDuration; no zone for an all-day or floating event). Returns the
 * new end, or null for an empty field or an end before the start. Pure, for
 * testing.
 */
export function shiftedEnd(
  oldStart: WallClock, oldEnd: WallClock, newStart: WallClock, zone: string | null, original?: string,
): WallClock | null {
  const length = compareWall(oldEnd, oldStart);
  if (!(length >= 0) || isNaN(compareWall(newStart, oldStart))) return null;
  // A year typed digit by digit passes through 0002, where no zone's clock is known.
  if (!zone || [oldStart, oldEnd, newStart].some((w) => w.year < 1000)) return shiftWallClock(newStart, 0, length / 1000);
  const duration = timedFormDuration(oldStart, oldEnd, zone, original);
  return getWallClock(endInstant(fromWallClock(newStart, zone), duration, zone), zone);
}

/** What the editor's Status, Show as and Visibility fields hold. */
interface EventVisibilityChoice {
  freeBusyStatus: CalendarEvent["freeBusyStatus"];
  /** Undefined when the field isn't offered: only the calendar's owner sets privacy. */
  privacy?: CalendarEvent["privacy"];
  /** Undefined when the field isn't offered: an invitation's status is the organizer's (#1909). */
  status?: CalendarEvent["status"];
}

/**
 * Status, free/busy and privacy for a save. A new event gets what the
 * editor holds, confirmed unless the user picked another status. An edit
 * sends each only when the user changed it: Stalwart 1.0 refuses an edit of
 * one occurrence whose privacy differs from its series', and an event
 * without CLASS or STATUS has no privacy or status at all. Pure, for testing.
 */
export function savedStatusFields(
  event: CalendarEvent | null | undefined,
  choice: EventVisibilityChoice = { freeBusyStatus: "busy", privacy: "public" },
): Partial<Pick<CalendarEvent, "status" | "freeBusyStatus" | "privacy">> {
  if (!event) {
    return { status: choice.status ?? "confirmed", freeBusyStatus: choice.freeBusyStatus, privacy: choice.privacy ?? "public" };
  }
  const fields: Partial<Pick<CalendarEvent, "status" | "freeBusyStatus" | "privacy">> = {};
  if (choice.status && choice.status !== (event.status ?? "confirmed")) fields.status = choice.status;
  if (choice.freeBusyStatus !== (event.freeBusyStatus ?? "busy")) fields.freeBusyStatus = choice.freeBusyStatus;
  if (choice.privacy && choice.privacy !== (event.privacy ?? "public")) fields.privacy = choice.privacy;
  return fields;
}

/**
 * What Show as starts at for a new event: an all-day one (a holiday, a
 * birthday, a trip) doesn't block the day, a timed one does, as in Outlook
 * and Google Calendar (#1684). Pure, for testing.
 */
export function defaultShowAs(allDay: boolean): CalendarEvent["freeBusyStatus"] {
  return allDay ? "free" : "busy";
}

/**
 * Whether an event uses a field that lives under More options, so the editor
 * opens with that section open: shown as free (a timed event), private or
 * hidden, tentative or cancelled, its own colour, or files. A copy starts
 * confirmed, so its status doesn't count. Pure, for testing.
 */
export function usesMoreOptions(
  seed: Pick<CalendarEvent, "freeBusyStatus" | "showWithoutTime" | "privacy" | "status" | "color" | "keywords"> | null | undefined,
  options: { isCopy?: boolean; attachmentCount?: number } = {},
): boolean {
  if (!seed) return false;
  if (!seed.showWithoutTime && seed.freeBusyStatus === "free") return true;
  if (seed.privacy && seed.privacy !== "public") return true;
  if (!options.isCopy && seed.status && seed.status !== "confirmed") return true;
  if (seed.color) return true;
  if (contactKeywordNames(seed.keywords ?? undefined).length > 0) return true;
  return (options.attachmentCount ?? 0) > 0;
}

/**
 * The end date after the end time is typed on a one-day event: an end
 * before the start runs into the next day (22:00 to 02:00). Pure, for testing.
 */
export function endDateForTime(startDate: string, startTime: string, endDate: string, endTime: string): string {
  if (endDate !== startDate || !startTime || !endTime || endTime >= startTime) return endDate;
  const next = addDays(new Date(`${startDate}T00:00:00`), 1);
  return isNaN(next.getTime()) ? endDate : format(next, "yyyy-MM-dd");
}

export function formatDateInput(d: Date): string {
  return format(d, "yyyy-MM-dd");
}

export function formatTimeInput(d: Date): string {
  return format(d, "HH:mm");
}

/** A date field and a time field as a LocalDateTime: midnight for an all-day start. */
export function formStart(date: string, time: string, allDay: boolean): string {
  return allDay ? `${date}T00:00:00` : `${date}T${time}:00`;
}

/** A date field and a time field as a LocalDateTime: the day's last second for an all-day end. */
export function formEnd(date: string, time: string, allDay: boolean): string {
  return allDay ? `${date}T23:59:59` : `${date}T${time}:00`;
}

const DAY_MS = 86400000;

/**
 * Whole calendar days on the clock, then the exact time left: Friday 10:00
 * to Monday 10:00 is P3D, which every week of a series, a clock change
 * included, ends at 10:00. Elapsed hours (PT72H) would end that week an hour
 * off. A length the event already has stays as it is while it still reaches
 * the chosen end, so an unchanged series keeps what its other weeks rely on.
 *
 * A length for a whole series (`forSeries`) is counted on the clock alone:
 * 01:00 to 04:00 set on the night the clocks go forward lasts two hours that
 * night, and three on every other day.
 */
export function timedFormDuration(
  start: WallClock, end: WallClock, zone: string | null, original: string | undefined, forSeries = false,
): string {
  const ms = zoneWallDurationMs(start, end, zone);
  if (original && parseDurationParts(original)) {
    const instant = fromWallClock(start, zone ?? "UTC");
    if (endInstant(instant, original, zone).getTime() - instant.getTime() === ms) return original;
  }
  const days = Math.max(0, Math.floor(compareWall(end, start) / DAY_MS));
  const rest = Math.max(0, Math.floor(zoneWallDurationMs(shiftWallClock(start, days, 0), end, forSeries ? null : zone) / 60000));
  if (!days) return formatTimedDuration(rest);
  return `P${days}D${rest ? formatTimedDuration(rest).slice(1) : ""}`;
}
