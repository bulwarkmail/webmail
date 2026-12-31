import type { CalendarEvent } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { copyOf, inInvitationAccount } from "@/lib/invitation-update";
import { useCalendarStore } from "@/stores/calendar-store";

// The calendar's copies of an invitation, fetched by its uid when the store
// does not hold them yet.

/** Finds the invitation's copy in the shared or group account and adds it to the store. */
export async function loadSharedInvitationCopy(client: IJMAPClient | null, sharedMailAccount: string | null, uid: string, login: string | null): Promise<CalendarEvent | null> {
  if (!client || !sharedMailAccount) return null;
  const known = useCalendarStore.getState().events.find((e) => inInvitationAccount(e, login, sharedMailAccount) && e.uid === uid);
  if (known) return known;
  const found = await client.queryCalendarEvents({ uid }, undefined, undefined, sharedMailAccount);
  // As the store holds a shared account's events: prefixed ids, store calendar ids.
  const accountCalendars = useCalendarStore.getState().calendars.filter((c) => inInvitationAccount(c, login, sharedMailAccount));
  const mapped = found.map((e): CalendarEvent => ({
    ...e,
    id: `${sharedMailAccount}:${e.id}`,
    originalId: e.id,
    originalCalendarIds: e.calendarIds,
    calendarIds: Object.fromEntries(Object.entries(e.calendarIds ?? {}).map(([id, on]) => [
      accountCalendars.find((c) => (c.originalId ?? c.id) === id)?.id ?? `${sharedMailAccount}:${id}`, on,
    ])),
    accountId: sharedMailAccount,
    accountName: accountCalendars[0]?.accountName,
    isShared: true,
  }));
  if (mapped.length === 0) return null;
  useCalendarStore.setState((s) => {
    const ids = new Set(s.events.map((e) => e.id));
    const added = mapped.filter((e) => !ids.has(e.id));
    return added.length > 0 ? { events: [...s.events, ...added] } : s;
  });
  return mapped.find((e) => !e.recurrenceId) ?? mapped[0];
}


/** Finds the invitation's copy in the user's own calendar on the server and adds it to the store. */
export async function loadOwnInvitationCopy(client: IJMAPClient | null, invitation: Partial<CalendarEvent>): Promise<CalendarEvent | null> {
  if (!client) return null;
  const { uid } = invitation;
  const found = copyOf((await client.queryCalendarEvents({ uid })).filter((e) => e.uid === uid && !e.isShared), invitation);
  if (found) {
    useCalendarStore.setState((s) => (s.events.some((e) => e.id === found.id) ? s : { events: [...s.events, found] }));
  }
  return found;
}
