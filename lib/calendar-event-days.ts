import { addDays, startOfDay } from "date-fns";
import { dayKey } from "@/lib/calendar-scroll-window";
import { getEventDayBounds, getEventStartDate } from "@/lib/calendar-utils";
import type { CalendarEvent } from "@/lib/jmap/types";

/** Visit each display day covered by an event, in input order within a day. */
export function forEachEventDay(
  events: CalendarEvent[],
  visit: (event: CalendarEvent, day: Date, key: string) => void,
) {
  for (const event of events) {
    let bounds: ReturnType<typeof getEventDayBounds>;
    try { bounds = getEventDayBounds(event); } catch { continue; }
    for (let day = bounds.startDay; day <= bounds.endDay; day = addDays(day, 1)) {
      visit(event, day, dayKey(day));
    }
  }
}

export interface AgendaDay {
  date: Date;
  dateKey: string;
  events: CalendarEvent[];
}

/**
 * Events by the days they cover, in time order; a multi-day event is listed
 * on each of its days. Days outside `range` (inclusive) are left out.
 */
export function groupEventsByDay(events: CalendarEvent[], range?: { start: Date; end: Date }): AgendaDay[] {
  const sorted = [...events].sort((a, b) => getEventStartDate(a).getTime() - getEventStartDate(b).getTime());
  const groups = new Map<string, AgendaDay>();
  const first = range ? startOfDay(range.start) : null;
  const last = range ? startOfDay(range.end) : null;
  forEachEventDay(sorted, (event, day, key) => {
    if ((first && day < first) || (last && day > last)) return;
    let group = groups.get(key);
    if (!group) {
      group = { date: day, dateKey: key, events: [] };
      groups.set(key, group);
    }
    group.events.push(event);
  });
  return [...groups.values()].sort((a, b) => a.date.getTime() - b.date.getTime());
}
