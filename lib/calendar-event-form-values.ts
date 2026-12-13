import { format, addDays } from "date-fns";
import type { CalendarEvent } from "@/lib/jmap/types";
import { formatTimedDuration } from "@/lib/calendar-duration";

/**
 * When an event's start is edited, the end moves with it to keep the SAME
 * duration (oldEnd - oldStart), so the appointment's length is preserved.
 * Returns the new end, or null for invalid or already-negative-duration input.
 * Pure, for testing.
 */
export function shiftedEnd(oldStart: Date, oldEnd: Date, newStart: Date): Date | null {
  if (isNaN(oldStart.getTime()) || isNaN(oldEnd.getTime()) || isNaN(newStart.getTime())) return null;
  const durationMs = oldEnd.getTime() - oldStart.getTime();
  if (durationMs < 0) return null;
  return new Date(newStart.getTime() + durationMs);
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
  seed: Pick<CalendarEvent, "freeBusyStatus" | "showWithoutTime" | "privacy" | "status" | "color"> | null | undefined,
  options: { isCopy?: boolean; attachmentCount?: number } = {},
): boolean {
  if (!seed) return false;
  if (!seed.showWithoutTime && seed.freeBusyStatus === "free") return true;
  if (seed.privacy && seed.privacy !== "public") return true;
  if (!options.isCopy && seed.status && seed.status !== "confirmed") return true;
  if (seed.color) return true;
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

export function buildDuration(startDate: Date, endDate: Date): string {
  const diffMs = endDate.getTime() - startDate.getTime();
  const totalMinutes = Math.max(0, Math.floor(diffMs / 60000));
  const days = Math.floor(totalMinutes / (24 * 60));
  if (days === 0) return formatTimedDuration(totalMinutes);
  const rest = totalMinutes % (24 * 60);
  return `P${days}D${rest ? formatTimedDuration(rest).slice(1) : ""}`;
}
