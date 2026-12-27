import { createListeners } from '@/lib/listeners';
import { isRecord } from '@/lib/is-record';

/**
 * Who didn't hear of a meeting that was saved or deleted all the same, and
 * why, as the server puts it: `notTold` in its answer to CalendarEvent/set
 * (Legacy Proxy, not in JMAP). One place shows them for every change, wherever
 * it was made (hooks/use-not-told-notices.ts).
 */
const listeners = createListeners<[reason: string]>();

export const onNotTold = listeners.subscribe;
export const reportNotTold = listeners.notify;

/** The reasons in an answer to CalendarEvent/set, each once. */
export function notToldReasons(result: unknown): string[] {
  const notTold = isRecord(result) ? result.notTold : null;
  if (!isRecord(notTold)) return [];
  return [...new Set(Object.values(notTold).filter((reason): reason is string => typeof reason === 'string' && reason !== ''))];
}

export function noteNotTold(result: unknown): void {
  notToldReasons(result).forEach((reason) => reportNotTold(reason));
}
