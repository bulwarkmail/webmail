import type { CalendarEvent } from '@/lib/jmap/types';

// An event also linked elsewhere belongs to the user. Removing it from
// one calendar must leave those other copies intact.
export function planEventRemoval(events: CalendarEvent[], calendarId: string) {
  const idsToDelete: string[] = [];
  const eventsToUnlink: Array<{ id: string; calendarIds: Record<string, boolean> }> = [];
  for (const e of events) {
    const otherCalIds = { ...(e.calendarIds || {}) };
    delete otherCalIds[calendarId];
    if (Object.keys(otherCalIds).length === 0) {
      idsToDelete.push(e.id);
    } else {
      eventsToUnlink.push({ id: e.id, calendarIds: otherCalIds });
    }
  }
  return { idsToDelete, eventsToUnlink };
}
