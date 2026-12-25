import { useAuthStore } from "@/stores/auth-store";
import { useCalendarStore } from "@/stores/calendar-store";
import { resolveMutationTarget } from "@/stores/calendar/occurrences";
import type { CalendarEvent } from "@/lib/jmap/types";

/**
 * The series an occurrence of the calendar belongs to, read from its server,
 * so that a file made from it holds the series' own start, its rule and its
 * changed occurrences. The event itself when it doesn't repeat or its series
 * can't be read.
 */
export async function loadSeries(event: CalendarEvent): Promise<CalendarEvent> {
  const target = resolveMutationTarget(useCalendarStore.getState().events, event.id, "series");
  if (target.realId === event.id && !event.recurrenceId) return event;
  const auth = useAuthStore.getState();
  const client = target.localAccountId ? auth.getClientForAccount(target.localAccountId) : auth.client;
  const series = await client?.getCalendarEvent(target.realId, target.targetAccountId).catch(() => null);
  return series ?? event;
}
