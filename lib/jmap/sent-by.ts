import { calendarEmail } from '@/lib/calendar-address';

/**
 * `sentBy`, the address of a delegate who organizes or answers for somebody,
 * as each Stalwart takes it. 1.0 copies it into iCalendar's SENT-BY, which has
 * to be a `mailto:` address. 1.3 adds the `mailto:` itself, and 1.4 refuses one
 * that is there already ("The email and sentBy properties must be valid email
 * addresses."). So it goes out with it, and without once a server refuses that.
 */

type Refusals = Record<string, { type?: string; description?: string } | undefined> | null;

/** Whether a CalendarEvent/set refused any object for its `sentBy`. */
export function refusesSentBy(
  result: { notCreated?: Refusals; notUpdated?: Refusals } | null | undefined,
): boolean {
  return [result?.notCreated, result?.notUpdated].some((refusals) => Object.values(refusals ?? {})
    .some((error) => error?.type === 'invalidProperties' && /\bsentBy\b/.test(error.description ?? '')));
}

/** The arguments with every `sentBy` as a bare address, or null when none has a `mailto:`. */
export function withBareSentBy(args: Record<string, unknown>): Record<string, unknown> | null {
  let changed = false;
  const bare = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(bare);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, member]) => {
      // Also as a pointer: participants/<id>/sentBy.
      if (typeof member !== 'string' || !/(?:^|\/)sentBy$/.test(key)) return [key, bare(member)];
      const address = calendarEmail(member);
      if (address !== member) changed = true;
      return [key, address];
    }));
  };
  const result = bare(args) as Record<string, unknown>;
  return changed ? result : null;
}
