import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { BusyPeriod, Calendar } from "@/lib/jmap/types";
import { availabilityCallsLeft, lookUpAvailability } from "@/lib/jmap/free-busy";
import { findFreeSlots, searchWindow, type Slot } from "@/lib/find-a-time";
import { loadAttendeeDirectory } from "./participant-availability";

interface Attendee {
  name: string;
  email: string;
  /** An optional attendee's busy time doesn't block a slot, so it isn't looked up. */
  optional?: boolean;
}

/** Why an attendee's calendar was left out of the search. */
export type NotCheckedReason = "external" | "unknown" | "not_found" | "error";

export interface SuggestionResult {
  slots: Slot[];
  notChecked: Array<{ email: string; name: string; reason: NotCheckedReason }>;
  /** Some attendees couldn't be looked up because directory queries are off. */
  directoryQueriesOff: boolean;
}

export type SuggestionOutcome =
  | { kind: "ok"; result: SuggestionResult }
  | { kind: "rate_limited" }
  | { kind: "unavailable" };

/**
 * The addresses of people whose calendar the user can see: an account shared
 * with them that holds a calendar they may read. For those, no busy time in
 * the answer means free. For everyone else it may only mean "not shared"
 * (Stalwart answers an empty list then too).
 */
export function visibleCalendarOwners(calendars: Pick<Calendar, "isShared" | "accountName" | "myRights">[]): Set<string> {
  const owners = new Set<string>();
  for (const c of calendars) {
    if (c.isShared && c.myRights?.mayReadItems && c.accountName?.includes("@")) owners.add(c.accountName.trim().toLowerCase());
  }
  return owners;
}

/**
 * Look up everyone Bulwark can and search the free slots; optional
 * attendees don't count and aren't looked up. One availability call per
 * required attendee it can resolve plus one for the organiser, over the whole
 * search window; refused up front when that would go over what is left of
 * Stalwart 1.0's 100 calls a minute.
 */
export async function suggestTimes(
  client: IJMAPClient,
  input: {
    attendees: Attendee[];
    durationMs: number;
    now: Date;
    timeZone: string;
    workingDays: unknown;
    dayStartHour: unknown;
    dayEndHour: unknown;
    visibleOwners: Set<string>;
    /**
     * The event being edited, as it is saved: its own time shows up as busy
     * for everyone who has it in their calendar, and must not hide itself.
     */
    ownWindow?: { start: Date; end: Date } | null;
  },
): Promise<SuggestionOutcome> {
  const directory = await loadAttendeeDirectory(client);
  const own = client.getUsername()?.trim().toLowerCase() ?? "";
  const ownId = directory.byEmail.get(own)?.id ?? client.getAccountId();
  const people = input.attendees.filter((a) => !a.optional && a.email.trim().toLowerCase() !== own);
  const notChecked: SuggestionResult["notChecked"] = [];
  const ids = new Map<string, string>();
  let directoryQueriesOff = false;
  for (const person of people) {
    const email = person.email.trim().toLowerCase();
    const principal = directory.byEmail.get(email);
    if (principal) {
      ids.set(email, principal.id);
    } else if (directory.complete) {
      notChecked.push({ email, name: person.name, reason: "external" });
    } else {
      if (directory.directoryQueriesOff) directoryQueriesOff = true;
      notChecked.push({ email, name: person.name, reason: "not_found" });
    }
  }
  const principalIds = [ownId, ...ids.values()];
  if (availabilityCallsLeft(client) < principalIds.length) return { kind: "rate_limited" };

  const window = searchWindow(input);
  const answers = await lookUpAvailability(client, principalIds, window.start, window.end);
  const busy: BusyPeriod[] = [];
  const own_ = answers[ownId];
  if (own_ && "periods" in own_) busy.push(...own_.periods);
  else if (own_ && "error" in own_ && own_.error === "forbidden") return { kind: "unavailable" };
  if (Object.values(answers).some((a) => "error" in a && a.error === "rateLimit")) return { kind: "rate_limited" };

  for (const [email, id] of ids) {
    const person = people.find((p) => p.email.trim().toLowerCase() === email)!;
    const answer = answers[id];
    if (!answer || "error" in answer) {
      if (answer && "error" in answer && answer.error === "forbidden") return { kind: "unavailable" };
      notChecked.push({ email, name: person.name, reason: "error" });
      continue;
    }
    // Stalwart answers the same empty list for someone with nothing on and
    // for someone whose calendar the user may not see: only a calendar the
    // user can see makes "no busy time" mean free.
    if (answer.periods.length === 0 && !input.visibleOwners.has(email)) {
      notChecked.push({ email, name: person.name, reason: "unknown" });
      continue;
    }
    busy.push(...answer.periods);
  }

  const saved = input.ownWindow;
  const others = saved
    ? busy.filter((p) => !(Date.parse(p.utcStart) === saved.start.getTime() && Date.parse(p.utcEnd) === saved.end.getTime()))
    : busy;
  const slots = findFreeSlots({ ...input, busy: others });
  return { kind: "ok", result: { slots, notChecked, directoryQueriesOff } };
}
