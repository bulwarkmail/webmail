import { format, subDays } from "date-fns";
import {
  MAX_OLDER_THAN_BY_UNIT,
  OLDER_THAN_PRESETS,
  sanitizeOlderThan,
  type OlderThanFilter,
  type OlderThanUnit,
  type SearchFilters,
} from "@/lib/jmap/search-utils";

export const DATE_PRESETS = [
  { key: "past_week", days: 7 },
  { key: "past_month", days: 30 },
  { key: "past_year", days: 365 },
] as const;

export type DateFilterMode = "custom" | "older_custom" | null;

/** `days` before today as the yyyy-mm-dd a date input holds, in local time. */
export function daysAgo(days: number, now = new Date()): string {
  return format(subDays(now, days), "yyyy-MM-dd");
}

export function sameOlderThan(a: OlderThanFilter | null | undefined, b: OlderThanFilter | null | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.value === b.value && a.unit === b.unit;
}

export function datePresetOf(filters: SearchFilters): string {
  const older = sanitizeOlderThan(filters.olderThan);
  if (older) {
    const preset = OLDER_THAN_PRESETS.find((p) => p.value === older.value && p.unit === older.unit);
    return preset ? preset.key : "older_custom";
  }
  if (!filters.dateAfter && !filters.dateBefore) return "any";
  if (!filters.dateBefore) {
    const preset = DATE_PRESETS.find((p) => daysAgo(p.days) === filters.dateAfter);
    if (preset) return preset.key;
  }
  return "custom";
}

export function parseOlderThanInput(raw: string, unit: OlderThanUnit): OlderThanFilter | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_OLDER_THAN_BY_UNIT[unit]) return null;
  return { value: parsed, unit };
}

export function olderThanLabelKey(unit: OlderThanUnit): "older_than_days" | "older_than_weeks" | "older_than_months" | "older_than_years" {
  switch (unit) {
    case "days": return "older_than_days";
    case "weeks": return "older_than_weeks";
    case "months": return "older_than_months";
    case "years": return "older_than_years";
  }
}

export function olderThanUnitKey(unit: OlderThanUnit): "unit_days" | "unit_weeks" | "unit_months" | "unit_years" {
  switch (unit) {
    case "days": return "unit_days";
    case "weeks": return "unit_weeks";
    case "months": return "unit_months";
    case "years": return "unit_years";
  }
}
