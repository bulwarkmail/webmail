/**
 * JSCalendar lengths use nominal weeks/days and exact time units. Some clients
 * write a time part whose last number has no unit, such as PT1H30. That number
 * counts in the unit after the one before it (PT1H30 is 90 minutes, PT1M30 is
 * 90 seconds). Nothing else is guessed: PT30 and P1D30 stay invalid, and P1M
 * is never read as minutes.
 */
const DURATION_RE = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?(\d+)?)?$/;

export function parseDurationParts(duration: string): { days: number; seconds: number } | null {
  const match = DURATION_RE.exec(duration);
  if (!match || duration === 'P' || duration.endsWith('T')) return null;
  const [, weeks, days, hours, minutes, seconds, unitless] = match;
  if (unitless && (seconds || (!hours && !minutes))) return null;
  const extra = unitless ? Number(unitless) * (minutes ? 1 : 60) : 0;
  return {
    days: Number(weeks || 0) * 7 + Number(days || 0),
    seconds: Number(hours || 0) * 3600 + Number(minutes || 0) * 60 + Number(seconds || 0) + extra,
  };
}

export function parseDurationSeconds(duration: string | undefined): number | null {
  const parts = duration && parseDurationParts(duration);
  return parts ? parts.days * 86400 + parts.seconds : null;
}

/** Whole minutes for compact event labels. Keep seconds for date arithmetic. */
export function durationMinutes(duration: string | undefined): number {
  return Math.floor((parseDurationSeconds(duration) ?? 0) / 60);
}

export function formatTimedDuration(minutes: number): string {
  if (!minutes) return 'PT0M';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return `PT${hours > 0 ? `${hours}H` : ''}${rest > 0 ? `${rest}M` : ''}`;
}
