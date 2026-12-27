import { createListeners } from '@/lib/listeners';
import { isRecord } from '@/lib/is-record';

/**
 * Why somebody wasn't told of a change to a meeting, or can't be, as the
 * server says it (Legacy Proxy, not in JMAP). `code` is what the app has its
 * own words for (hooks/use-telling-reason.ts); `description` is the server's
 * sentence, for a code it doesn't know.
 */
export interface TellingReason {
  code: string;
  description: string;
  /** Whom it is about. */
  emails?: string[];
  /** `tooMany`: how many people can be invited in an hour. */
  limit?: number;
  /** `tooMany`: how many of `emails` count towards it, which those invited before don't. */
  counted?: number;
  /** Who got the message already, when the change is refused after part of them did. */
  told?: string[];
}

const addresses = (value: unknown): string[] | undefined => {
  const list = Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && item !== '') : [];
  return list.length > 0 ? list : undefined;
};

/** A reason in the server's answer; `description` stands in when it has none of its own (a refusal's SetError). */
export function tellingReason(value: unknown, description = ''): TellingReason | null {
  if (!isRecord(value) || typeof value.code !== 'string') return null;
  const emails = addresses(value.emails);
  const told = addresses(value.told);
  return {
    code: value.code,
    description: typeof value.description === 'string' && value.description !== '' ? value.description : description,
    ...(emails ? { emails } : {}),
    ...(told ? { told } : {}),
    ...(typeof value.limit === 'number' ? { limit: value.limit } : {}),
    ...(typeof value.counted === 'number' ? { counted: value.counted } : {}),
  };
}

/** More people than can be invited in an hour: waiting doesn't help. */
export const exceedsLimit = (reason: TellingReason): boolean =>
  reason.code === 'tooMany' && reason.limit !== undefined && (reason.counted ?? reason.emails?.length ?? 0) > reason.limit;

/** Whether the same change can be made without telling the others: not when the message is out already, or it can't be made at all. */
export const canGoOnWithoutTelling = (reason: TellingReason | null): boolean =>
  reason?.code !== 'notSaved' && reason?.code !== 'organizerChanged';

/**
 * Who didn't hear of a meeting that was saved or deleted all the same:
 * `notTold` in the server's answer to CalendarEvent/set. One place shows it
 * for every change, wherever it was made (hooks/use-not-told-notices.ts).
 */
const listeners = createListeners<[reasons: TellingReason[]]>();

export const onNotTold = listeners.subscribe;
export const reportNotTold = listeners.notify;

/** The reasons in an answer to CalendarEvent/set, each once. */
export function notToldReasons(result: unknown): TellingReason[] {
  const notTold = isRecord(result) ? result.notTold : null;
  if (!isRecord(notTold)) return [];
  const reasons = Object.values(notTold).flatMap((list) => (Array.isArray(list) ? list : [])).map((reason) => tellingReason(reason));
  return [...new Map(reasons.filter((reason) => reason !== null).map((reason) => [JSON.stringify(reason), reason])).values()];
}

export function noteNotTold(result: unknown): void {
  const reasons = notToldReasons(result);
  if (reasons.length > 0) reportNotTold(reasons);
}
