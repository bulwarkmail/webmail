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
  // A local color override on a shared calendar wins over per-event colors,
  // so the whole shared calendar paints uniformly in the viewer's chosen hue.
  if (calendar?.colorIsLocalOverride && calendar.color) {
    return sanitizeColor(calendar.color);
  }
  return sanitizeColor(event.color, sanitizeColor(calendar?.color));
}
