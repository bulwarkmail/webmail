import type { CalendarEvent, Calendar } from "@/lib/jmap/types";
import { namedColorHex } from "@/lib/css-named-colors";

// A colour name ("red", as other calendar apps write it) as its hex value, so
// it draws, tints and maps to the colour-blind palette like a hex colour.
export function sanitizeColor(color: string | null | undefined, fallback = "#3b82f6"): string {
  if (!color) return fallback;
  if (/^#[0-9a-fA-F]{3,8}$/.test(color)) return color;
  if (/^(rgb|hsl)a?\([\d\s,.%/]+\)$/.test(color)) return color;
  return namedColorHex(color) ?? fallback;
}

export function getEventColor(event: CalendarEvent, calendar?: Calendar): string {
  // An event's own colour wins over its calendar's, a shared calendar's local
  // colour included: JMAP Calendars keeps it per user, so it is the viewer's
  // own choice (#2072).
  return sanitizeColor(event.color, sanitizeColor(calendar?.color));
}
