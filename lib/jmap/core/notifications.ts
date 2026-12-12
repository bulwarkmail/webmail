import { answerAt } from './calls';
import { jmapError, jmapSetError, type JmapErrorInfo } from './errors';
import type { JmapResponse } from './protocol';

export function confirmDismissal(response: JmapResponse, type: 'CalendarEventNotification' | 'ShareNotification', failure: string): void {
  // A dismissal the server refused comes back on the next load.
  const [name, result] = answerAt(response) ?? [];
  if (name !== `${type}/set`) {
    throw jmapError(`${failure}: ${result?.description || result?.type || 'no response'}`, result);
  }
  // One that is gone already is as good as dismissed.
  const kept = Object.values((result?.notDestroyed ?? {}) as Record<string, JmapErrorInfo>).find((error) => error?.type !== "notFound");
  if (kept) throw jmapSetError(`${failure}: ${kept.description || kept.type || 'unknown error'}`, kept);
}
