/** A date text in milliseconds; null for one that is no date, and for anything but text. */
export function dateMs(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}
