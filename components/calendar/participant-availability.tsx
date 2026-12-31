"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useAuthStore } from "@/stores/auth-store";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { BusyPeriod, Principal } from "@/lib/jmap/types";
import { loadScopedPrincipalDirectory } from "@/lib/directory-scope";
import { calendarAddressKey } from "@/lib/calendar-address";
import {
  checkAvailabilityAccess, emptyMeansFree, knownAvailabilityAccess, lookUpAvailability, refusesAllLookups, revokeAvailabilityAccess,
} from "@/lib/jmap/free-busy";

interface Attendee {
  name: string;
  email: string;
  optional?: boolean;
}

/**
 * `unknown`: the address is not a user in a complete directory listing.
 * `not_looked_up`: the server refused to list its users (directory queries
 * off), so the address could not be matched to anyone.
 * `no_busy_times`: the user may not see that person's free/busy, or the
 * server gave no busy time for their day without telling the two apart
 * (Stalwart up to 1.3.1).
 * `error`: the lookup failed or was rate-limited, so nothing is known.
 */
export type AvailabilityStatus = "free" | "busy" | "tentative" | "no_busy_times" | "unknown" | "not_looked_up" | "error" | "checking";

/**
 * The status of one attendee for the window, given their busy periods:
 * any confirmed/unavailable overlap wins over a tentative one.
 */
export function availabilityFor(periods: BusyPeriod[], start: Date, end: Date): "free" | "busy" | "tentative" {
  let status: "free" | "busy" | "tentative" = "free";
  for (const p of periods) {
    const pStart = new Date(p.utcStart).getTime();
    const pEnd = new Date(p.utcEnd).getTime();
    if (pStart < end.getTime() && pEnd > start.getTime()) {
      if (p.busyStatus === "tentative") {
        if (status === "free") status = "tentative";
      } else {
        return "busy";
      }
    }
  }
  return status;
}

/**
 * The busy period the window overlaps that decides the status: the first
 * confirmed one, else the first tentative one. Null when free.
 */
export function decidingPeriod(periods: BusyPeriod[], start: Date, end: Date): BusyPeriod | null {
  let tentative: BusyPeriod | null = null;
  for (const p of periods) {
    const pStart = new Date(p.utcStart).getTime();
    const pEnd = new Date(p.utcEnd).getTime();
    if (pStart < end.getTime() && pEnd > start.getTime()) {
      if (p.busyStatus !== "tentative") return p;
      tentative ??= p;
    }
  }
  return tentative;
}

/** One attendee's availability, with the busy period that makes them busy. */
export interface AttendeeAvailability {
  status: AvailabilityStatus;
  period?: { start: Date; end: Date };
}

/** Who the attendees are on this server, as far as the directory tells. */
export interface AttendeeDirectory {
  byEmail: Map<string, Principal>;
  /** The listing names every user, so an address that isn't in it is not one. */
  complete: boolean;
  /** The server refused the listing because directory queries are off (Stalwart 1.0's default). */
  directoryQueriesOff: boolean;
}

/**
 * The principal directory by address. A refused listing still holds the
 * principals the user shares an account with (Principal/get answers for
 * those). Stalwart 1.0.1 looks up their free/busy with directory queries
 * off, so they are checked; the 1.0 builds that refuse the lookups as well
 * say so with `forbidden` on the lookup.
 */
export async function loadAttendeeDirectory(client: IJMAPClient): Promise<AttendeeDirectory> {
  const directory = await loadScopedPrincipalDirectory(client);
  const byEmail = new Map<string, Principal>();
  for (const p of directory.principals) {
    if (p.email) byEmail.set(calendarAddressKey(p.email), p);
  }
  return {
    byEmail,
    complete: directory.status === "ok",
    directoryQueriesOff: directory.status === "restricted" && !!directory.directoryQueriesOff,
  };
}

/** An attendee as the directory finds them: a user here (`id`), or why they can't be looked up. */
export interface ResolvedAttendee<T> {
  attendee: T;
  /** As calendarAddressKey gives it. */
  email: string;
  id?: string;
  reason?: "external" | "not_found";
}

/**
 * The organiser's principal and each attendee's, the one lookup the
 * guest-scheduling flows share (Find a time, the scheduling assistant and
 * approving a booking request). The organiser, empty addresses and repeats
 * are left out of `people`. Without a directory entry the organiser is
 * looked up by their account id.
 */
export async function resolveAttendees<T extends { email: string }>(
  client: IJMAPClient,
  attendees: T[],
): Promise<{ own: string; ownId: string; people: ResolvedAttendee<T>[]; directoryQueriesOff: boolean }> {
  const directory = await loadAttendeeDirectory(client);
  const own = calendarAddressKey(client.getUsername());
  const ownId = directory.byEmail.get(own)?.id ?? client.getAccountId();
  const seen = new Set<string>([own]);
  const people: ResolvedAttendee<T>[] = [];
  let directoryQueriesOff = false;
  for (const attendee of attendees) {
    const email = calendarAddressKey(attendee.email);
    if (!email || seen.has(email)) continue;
    seen.add(email);
    const principal = directory.byEmail.get(email);
    if (principal) people.push({ attendee, email, id: principal.id });
    else if (directory.complete) people.push({ attendee, email, reason: "external" });
    else {
      if (directory.directoryQueriesOff) directoryQueriesOff = true;
      people.push({ attendee, email, reason: "not_found" });
    }
  }
  return { own, ownId, people, directoryQueriesOff };
}

/**
 * The status of every address for the window, or null when the server won't
 * answer free/busy for this user at all.
 */
async function lookUpStatuses(
  client: IJMAPClient,
  emails: string[],
  start: Date,
  end: Date,
): Promise<Record<string, AttendeeAvailability> | null> {
  const { byEmail, complete, directoryQueriesOff } = await loadAttendeeDirectory(client);
  const principalIds = emails.flatMap((email) => byEmail.get(email)?.id ?? []);
  const answers = await lookUpAvailability(client, principalIds, start, end);
  const ownId = byEmail.get(calendarAddressKey(client.getUsername()))?.id ?? client.getAccountId();
  if (await refusesAllLookups(client, answers, ownId, start, end)) return null;
  const statuses: Record<string, AttendeeAvailability> = {};
  for (const email of emails) {
    const principal = byEmail.get(email);
    if (!principal) {
      // Only a complete listing shows that an address is not a user here.
      statuses[email] = { status: complete ? "unknown" : directoryQueriesOff ? "not_looked_up" : "error" };
      continue;
    }
    const answer = answers[principal.id];
    if ("error" in answer) {
      statuses[email] = { status: answer.error === "forbidden" ? "no_busy_times" : "error" };
    } else if (answer.periods.length === 0 && !emptyMeansFree(client)) {
      // An empty answer may also be what someone gets who may not see this
      // person's free/busy, so it doesn't mean "available".
      statuses[email] = { status: "no_busy_times" };
    } else {
      const period = decidingPeriod(answer.periods, start, end);
      statuses[email] = period
        ? { status: availabilityFor(answer.periods, start, end), period: { start: new Date(period.utcStart), end: new Date(period.utcEnd) } }
        : { status: "free" };
    }
  }
  return statuses;
}

/** What the editor shows for the attendees' free/busy. */
export type AttendeeAvailabilityView =
  /** Nothing to show: no attendees, no valid window, or a server without free/busy. */
  | { kind: "hidden" }
  /** The server refuses free/busy for this user. */
  | { kind: "unavailable" }
  | { kind: "ok"; statuses: Record<string, AttendeeAvailability>; notLookedUp: boolean };

/**
 * Free/busy of the invited attendees for the event window
 * (Principal/getAvailability), by lowercased address. Only attendees that
 * are principals on this server can be checked; external addresses show as
 * unknown. Hidden until the server has said whether it answers free/busy
 * for this user, so a server that refuses never flashes attendees being
 * checked.
 */
export function useAttendeeAvailability(attendees: Attendee[], start: Date | null, end: Date | null): AttendeeAvailabilityView {
  const client = useAuthStore((s) => s.client);
  const supported = !!client?.supportsAvailability?.() && !!client.getPrincipalsAvailability;
  const [statuses, setStatuses] = useState<Record<string, AttendeeAvailability>>({});
  const [access, setAccess] = useState<{ client: IJMAPClient; allowed: boolean } | null>(null);
  const requestSeq = useRef(0);

  const emails = useMemo(
    () => Array.from(new Set(attendees.map((a) => calendarAddressKey(a.email)).filter(Boolean))),
    [attendees],
  );
  const emailsKey = emails.join(",");
  const startMs = start?.getTime() ?? null;
  const endMs = end?.getTime() ?? null;
  const windowValid = startMs !== null && endMs !== null && endMs > startMs;
  const wanted = !!client && supported && emails.length > 0 && windowValid;
  const allowed = !client ? undefined : access?.client === client ? access.allowed : knownAvailabilityAccess(client);

  useEffect(() => {
    if (!wanted || allowed !== undefined) return;
    let cancelled = false;
    void checkAvailabilityAccess(client!).then((ok) => {
      if (!cancelled) setAccess({ client: client!, allowed: ok });
    });
    return () => { cancelled = true; };
  }, [client, wanted, allowed]);

  useEffect(() => {
    if (!wanted || allowed !== true) {
      setStatuses({});
      return;
    }
    const seq = ++requestSeq.current;
    setStatuses(Object.fromEntries(emails.map((e) => [e, { status: "checking" as const }])));
    // Debounce: typing a time or adding several people must not fire a
    // query per keystroke.
    const timer = setTimeout(async () => {
      const results = await lookUpStatuses(client!, emails, new Date(startMs!), new Date(endMs!));
      if (seq !== requestSeq.current) return;
      if (results === null) {
        revokeAvailabilityAccess(client!);
        setAccess({ client: client!, allowed: false });
        return;
      }
      setStatuses(results);
    }, 400);
    return () => clearTimeout(timer);
    // emailsKey stands in for the emails array identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, wanted, allowed, emailsKey, startMs, endMs]);

  if (!wanted) return { kind: "hidden" };
  // Stalwart 1.0 with directory queries off (its default), or a role without
  // the permission to look up free/busy: the lookups are refused.
  if (allowed === false) return { kind: "unavailable" };
  if (allowed !== true) return { kind: "hidden" };
  return { kind: "ok", statuses, notLookedUp: Object.values(statuses).some((s) => s.status === "not_looked_up") };
}
