import { addDays, isSameDay } from "date-fns";
import { useSettingsStore } from "@/stores/settings-store";
import {
  getBrowserTimeZone,
  resolveTimeZone,
  toZonedDisplayDate,
  fromZonedDisplayDate,
} from "@/lib/timezone-core";

export * from "@/lib/timezone-core";

/** The zone all instants should be displayed in: the user's override, else the browser's. */
export function getEffectiveTimeZone(): string {
  return resolveTimeZone(useSettingsStore.getState().timeZone);
}

/**
 * Instant -> display date for the calendar grid. Identity unless the user's
 * time zone override differs from the browser zone.
 */
export function toDisplayDate(
  date: Date,
  timeZone = getEffectiveTimeZone(),
): Date {
  if (timeZone === getBrowserTimeZone()) return date;
  return toZonedDisplayDate(date, timeZone);
}

/** Display date (from the calendar grid) -> real instant. Inverse of `toDisplayDate`. */
export function fromDisplayDate(date: Date): Date {
  const timeZone = getEffectiveTimeZone();
  if (timeZone === getBrowserTimeZone()) return date;
  return fromZonedDisplayDate(date, timeZone);
}

/** "Now" as a display date - what the clock on the wall in the effective zone reads. */
export function displayNow(): Date {
  return toDisplayDate(new Date());
}

/** Is the display date `date` on today's calendar day in the effective zone? */
export function isDisplayToday(date: Date): boolean {
  return isSameDay(date, displayNow());
}

/** Is the display date `date` on tomorrow's calendar day in the effective zone? */
export function isDisplayTomorrow(date: Date): boolean {
  return isSameDay(date, addDays(displayNow(), 1));
}
