/** JSCalendar lengths use nominal weeks/days and exact time units. */
const DURATION_RE = /^P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/;

export function parseDurationParts(duration: string): { days: number; seconds: number } | null {
  const match = DURATION_RE.exec(duration);
  if (!match || duration === 'P' || duration.endsWith('T')) return null;
  return {
    days: Number(match[1] || 0) * 7 + Number(match[2] || 0),
    seconds: Number(match[3] || 0) * 3600 + Number(match[4] || 0) * 60 + Number(match[5] || 0),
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
