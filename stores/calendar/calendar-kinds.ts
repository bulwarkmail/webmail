import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar } from '@/lib/jmap/types';
import { subscriptionOwnerFor } from '@/lib/calendar-subscription-sync';
import type { TaskCalendarKind } from '@/stores/calendar/types';
import { stripLocalAccountPrefix } from '@/lib/cross-account-ids';

/** Identifies the login a subscription belongs to: server plus login name. */
export function subscriptionOwner(client: Pick<IJMAPClient, 'getServerUrl' | 'getUsername'>): string {
  return subscriptionOwnerFor(client.getServerUrl(), client.getUsername());
}

/**
 * Whether `calendar` holds the feed of `sub`. A subscription names its calendar
 * by the server's id, a calendar shown beside other logins' carries the login
 * in front of its own. Ids repeat across accounts, so the account counts too.
 */
export function isCalendarOfSubscription(
  sub: { calendarId: string; accountId?: string },
  calendar: { id: string; originalId?: string; localAccountId?: string; accountId?: string },
): boolean {
  return sub.calendarId === (calendar.originalId ?? stripLocalAccountPrefix(calendar.id, calendar.localAccountId))
    && (!sub.accountId || !calendar.accountId || sub.accountId === calendar.accountId);
}

/** A calendar's key in taskCalendarKinds: ids repeat across logins. */
export function taskKindKey(owner: string, rawCalendarId: string): string {
  return `${owner}\n${rawCalendarId}`;
}

/**
 * Marks the calendars made here to hold tasks (#1595). Stalwart's
 * Calendar/get doesn't name the components a calendar takes, so an empty
 * "Tasks" calendar would show on the grid as an events calendar, and neither
 * it nor an empty "Events and tasks" one would be offered for a task, and one
 * for both would leave the grid as soon as tasks were all it held. Only
 * a login's own calendars are marked. `ownerOf` names the login a calendar
 * was loaded through, or undefined when that can't be told.
 */
export function withTaskKinds(
  calendars: Calendar[],
  kinds: Record<string, TaskCalendarKind>,
  ownerOf: (calendar: Calendar) => string | undefined,
): Calendar[] {
  if (Object.keys(kinds).length === 0) return calendars;
  return calendars.map((calendar) => {
    if (calendar.isShared || calendar.isCompany) return calendar;
    const owner = ownerOf(calendar);
    if (!owner) return calendar;
    const rawId = calendar.originalId || stripLocalAccountPrefix(calendar.id, calendar.localAccountId);
    const kind = kinds[taskKindKey(owner, rawId)];
    if (!kind) return calendar;
    // One for both stays on the grid while tasks are all it holds so far.
    return { ...calendar, isTasksOnly: kind === 'tasks', takesTasks: true, ...(kind === 'tasks' ? { refusesEvents: true } : {}) };
  });
}

/**
 * The remembered kinds without the ones whose calendar is gone from a login
 * that was just listed: the server may hand a deleted calendar's id to a new
 * one, which must not inherit the mark.
 */
export function prunedTaskKinds(
  kinds: Record<string, TaskCalendarKind>,
  listedOwners: string[],
  calendars: Calendar[],
  ownerOf: (calendar: Calendar) => string | undefined,
): Record<string, TaskCalendarKind> {
  if (Object.keys(kinds).length === 0) return kinds;
  const present = new Set<string>();
  for (const calendar of calendars) {
    const owner = ownerOf(calendar);
    if (!owner || calendar.isShared) continue;
    present.add(taskKindKey(owner, calendar.originalId || stripLocalAccountPrefix(calendar.id, calendar.localAccountId)));
  }
  const listed = listedOwners.map((owner) => `${owner}\n`);
  const kept = Object.entries(kinds).filter(([key]) => present.has(key) || !listed.some((prefix) => key.startsWith(prefix)));
  return kept.length === Object.keys(kinds).length ? kinds : Object.fromEntries(kept);
}
