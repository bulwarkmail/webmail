"use client";

import { useEffect, useMemo, useState } from "react";
import type { CalendarEvent } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { sameRecurrenceId } from "@/lib/calendar-cancellation";
import { findInCalendar } from "@/lib/invitation-update";

/**
 * What the calendar holds of what an invitation is about, out of `copies`, the
 * listed events with its uid: for an invitation to one day of a series that
 * day, for one to the whole event the series or single event and not one of
 * the days on screen. Undefined until it is known; null when the calendar
 * doesn't have it, with `noSuchDay` when it is a day its series doesn't have.
 */
export function useStoredVersion(client: IJMAPClient | null, copies: CalendarEvent[], invitation: Partial<CalendarEvent> | null): { storedVersion: CalendarEvent | null | undefined; noSuchDay: boolean } {
  const listed = invitation
    ? copies.find((copy) => (invitation.recurrenceId ? sameRecurrenceId(copy, invitation) : !copy.recurrenceId))
    : undefined;
  const asks = !!client && !!invitation && copies.length > 0 && !listed;
  const version = asks ? copies.map((copy) => [copy.id, copy.sequence, copy.updated, copy.start].join("|")).join() : "";
  const [found, setFound] = useState<CalendarEvent | "noSuchDay" | null | undefined>(undefined);
  // Read when the lookup runs: the list is a new one with every render.
  const current = useMemo(() => ({ copies }), [version]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!asks || !client || !invitation) return;
    let wanted = true;
    findInCalendar(client, current.copies, invitation).catch(() => null)
      .then((event) => { if (wanted) setFound(event); });
    return () => { wanted = false; };
  }, [asks, client, invitation, current]);

  const noSuchDay = asks && found === "noSuchDay";
  return { storedVersion: listed ?? (asks && found !== "noSuchDay" ? found : null), noSuchDay };
}
