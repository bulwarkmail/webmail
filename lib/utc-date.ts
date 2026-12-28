/** `date` as a JMAP UTCDate: no fractional seconds (RFC 8620 section 1.4). Throws for an invalid date. */
export function utcDate(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}
