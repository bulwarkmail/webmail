import { isRecord } from '@/lib/is-record';

const COMMENT = 'participationComment';

/**
 * What is written to an event, without what guests wrote with their answers:
 * that is for the organizer, so only a server that keeps it there gets it.
 * Covers whole participants, patches into one, and changed days.
 */
export function withoutGuestComments<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutGuestComments) as T;
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key, held]) => held === null || (key !== COMMENT && !key.endsWith(`/${COMMENT}`)))
    .map(([key, held]) => [key, withoutGuestComments(held)])) as T;
}
