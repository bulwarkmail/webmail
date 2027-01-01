import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
import { sanitizeOutgoingCalendarEventData } from '@/lib/calendar-event-normalization';
import { generateUUID } from '@/lib/uuid';
import { canCreateEventsIn } from '@/lib/calendar-editability';
import { CALENDAR_COLORS } from '@/lib/shared-calendar-colors';

/**
 * Which calendars something new can go into, and how a chooser groups them
 * when several accounts are signed in (pim-p2-2, p2-3, p2-4, p2-13).
 *
 * In the aggregated view every calendar carries the local account it came
 * from (`localAccountId`); with one account none does, and there is one group.
 */

/** What a chooser needs of a signed-in account. */
export interface TargetAccount {
  id: string;
  email?: string;
  username?: string;
}

/** The account's address, as the account menu names it. Never the display name: two accounts of one person share it. */
export function accountAddress(account: TargetAccount | undefined): string {
  return account?.email || account?.username || account?.id || '';
}

/** The local account a calendar belongs to; '' with one account. */
export function calendarAccountKey(calendar: Pick<Calendar, 'localAccountId'>): string {
  return calendar.localAccountId ?? '';
}

/** The account that owns a calendar: its local login for own ones, and the shared account within that login for shared ones. */
function calendarOwnerKey(calendar: Pick<Calendar, 'id' | 'localAccountId' | 'isShared' | 'accountId' | 'accountName'>): string {
  const login = calendarAccountKey(calendar);
  return calendar.isShared
    ? `shared\0${login}\0${calendar.accountId || calendar.accountName || calendar.id}`
    : `own\0${login}`;
}

/**
 * Adds the owning account's name in parentheses when two calendars in the same
 * picker group share a display name and belong to different accounts (e.g. the
 * user's own "Work" next to a shared "Work" from a colleague).
 */
export function disambiguateCalendarLabel(
  calendar: Pick<Calendar, 'id' | 'accountId' | 'accountName' | 'isShared' | 'localAccountId'>,
  groupCalendars: ReadonlyArray<Pick<Calendar, 'id' | 'accountId' | 'accountName' | 'isShared' | 'localAccountId'>>,
  baseLabel: (cal: Pick<Calendar, 'id' | 'accountId' | 'accountName' | 'isShared' | 'localAccountId'>) => string,
  accounts: readonly TargetAccount[],
  activeAccountId?: string | null,
): string {
  const name = baseLabel(calendar);
  const same = groupCalendars.filter((other) => baseLabel(other) === name);
  if (same.length < 2) return name;
  const distinctAccounts = new Set(
    same.map((c) => `${c.localAccountId ?? activeAccountId ?? ''}\0${c.accountId || c.accountName || (c.isShared ? `shared:${c.id}` : '')}`),
  );
  if (distinctAccounts.size < 2) return name;
  const loginId = calendar.localAccountId ?? activeAccountId ?? undefined;
  const owner = calendar.isShared
    ? (calendar.accountName || '')
    : (calendar.accountName || accountAddress(accounts.find((a) => a.id === loginId)));
  if (!owner || name.endsWith(`(${owner})`)) return name;
  return `${name} (${owner})`;
}

/**
 * Whether `calendar`, one of `calendars`, is a place for events. A task list
 * is none. A calendar that only happens to hold nothing but tasks so far stays
 * usable for events when it is its account's default, or when that account has
 * no other writable calendar for events.
 */
export function takesEvents(
  calendar: Calendar,
  calendars: Calendar[],
  isSubscriptionCalendar?: (id: string) => boolean,
): boolean {
  if (!calendar.isTasksOnly) return true;
  if (calendar.refusesEvents) return false;
  if (calendar.isDefault) return true;
  const owner = calendarOwnerKey(calendar);
  return !calendars.some((c) => !c.isCompany && calendarOwnerKey(c) === owner
    && (!c.isTasksOnly || (c.isDefault && !c.refusesEvents)) && canCreateEventsIn(c, isSubscriptionCalendar));
}

/**
 * Calendars a new event can go into: they take events (`takesEvents`), are
 * writable and not a feed. `keepId` stays listed whatever it is,
 * so an event that already sits in a task list keeps its one option.
 */
export function eventTargets(
  calendars: Calendar[],
  isSubscriptionCalendar?: (id: string) => boolean,
  keepId?: string,
): Calendar[] {
  return calendars.filter((c) => c.id === keepId || (!c.isCompany && canCreateEventsIn(c, isSubscriptionCalendar) && takesEvents(c, calendars, isSubscriptionCalendar)));
}

/**
 * Calendars a task can go into: the user's own lists first, then each writable
 * shared account's task list(s), or else its default calendar, or else its
 * first writable one. Feeds, company calendars and calendars that refuse tasks
 * stay out, except `keepId` so an existing task keeps its current list.
 */
export function taskTargets(
  calendars: Calendar[],
  isSubscriptionCalendar?: (id: string) => boolean,
  options: { keepId?: string; holdingTasks?: Iterable<string> } = {},
): Calendar[] {
  const holding = new Set(options.holdingTasks ?? []);
  const writable = calendars.filter((c) => !c.isCompany && !c.refusesTasks && canCreateEventsIn(c, isSubscriptionCalendar));
  const isTaskList = (c: Calendar) => Boolean(c.isTasksOnly || c.takesTasks || holding.has(c.id));

  const pickForBucket = (bucket: Calendar[]): Calendar[] => {
    const lists = bucket.filter(isTaskList);
    if (lists.length > 0) return lists;
    const fallback = bucket.find((c) => c.isDefault) ?? bucket[0];
    return fallback ? [fallback] : [];
  };

  const ownBuckets = new Map<string, Calendar[]>();
  const sharedBuckets = new Map<string, Calendar[]>();
  for (const cal of writable) {
    if (cal.isShared) {
      const key = calendarOwnerKey(cal);
      sharedBuckets.set(key, [...(sharedBuckets.get(key) ?? []), cal]);
    } else {
      const key = calendarAccountKey(cal);
      ownBuckets.set(key, [...(ownBuckets.get(key) ?? []), cal]);
    }
  }

  const chosen: Calendar[] = [];
  const chosenIds = new Set<string>();
  const add = (cal: Calendar) => {
    if (chosenIds.has(cal.id)) return;
    chosenIds.add(cal.id);
    chosen.push(cal);
  };

  for (const bucket of ownBuckets.values()) {
    for (const cal of pickForBucket(bucket)) add(cal);
  }
  for (const bucket of sharedBuckets.values()) {
    for (const cal of pickForBucket(bucket)) add(cal);
  }
  if (options.keepId && !chosenIds.has(options.keepId)) {
    const kept = calendars.find((c) => c.id === options.keepId);
    if (kept) add(kept);
  }
  return chosen;
}

/**
 * Where a new task goes without the user picking a list: the first writable
 * own task-only list, else the own default calendar, else the first writable
 * own calendar of the active login. Never returns a shared list or another
 * login's list.
 */
export function defaultTaskList(
  calendars: Calendar[],
  activeAccountId?: string | null,
  isSubscriptionCalendar?: (id: string) => boolean,
): Calendar | undefined {
  const ownWritable = calendars.filter(
    (c) => !c.isShared && !c.isCompany && !c.refusesTasks && canCreateEventsIn(c, isSubscriptionCalendar),
  );
  const matchesLogin = (c: Calendar) => (activeAccountId
    ? (!c.localAccountId || c.localAccountId === activeAccountId)
    : !c.localAccountId);
  const list = ownWritable.filter(matchesLogin);
  return list.find((c) => c.isTasksOnly) ?? list.find((c) => c.isDefault) ?? list[0];
}

/**
 * Groups task lists for a chooser: the user's own logins first (active login
 * first, under each account address), then each shared account under its own
 * address or name. Flat when one login is signed in and no shared list is shown.
 */
export function groupTaskCalendars<T extends Pick<Calendar, 'id' | 'localAccountId' | 'isShared' | 'accountId' | 'accountName'>>(
  calendars: T[],
  accounts: TargetAccount[],
  activeAccountId: string | null | undefined,
  ownFallbackLabel?: string,
): CalendarGroup<T>[] {
  const own = calendars.filter((c) => !c.isShared);
  const shared = calendars.filter((c) => c.isShared);
  if (shared.length === 0) {
    return groupCalendarsByAccount(own, accounts, activeAccountId);
  }
  const ownGroups = groupCalendarsByAccount(own, accounts, activeAccountId).map((group) => {
    if (group.label !== null) return group;
    const account = accounts.find((a) => a.id === (group.key || activeAccountId));
    const label = accountAddress(account) || group.calendars[0]?.accountName || ownFallbackLabel || null;
    return { ...group, label };
  });
  const byShared = new Map<string, { label: string; calendars: T[] }>();
  for (const cal of shared) {
    const key = calendarOwnerKey(cal);
    const existing = byShared.get(key);
    if (existing) {
      existing.calendars.push(cal);
    } else {
      byShared.set(key, {
        label: cal.accountName || cal.accountId || cal.id,
        calendars: [cal],
      });
    }
  }
  const sharedGroups: CalendarGroup<T>[] = Array.from(byShared.entries()).map(([key, g]) => ({
    key,
    label: g.label,
    calendars: g.calendars,
  }));
  return [...ownGroups, ...sharedGroups];
}

export interface CalendarGroup<T extends Pick<Calendar, 'localAccountId'> = Calendar> {
  /** The local account id, '' for calendars of the one signed-in account. */
  key: string;
  /** The account's address; null when there's only one group. */
  label: string | null;
  calendars: T[];
}

/**
 * Calendars by account: the active one first, then the others in the order
 * they were added, each named by its address. One group without a label
 * when only one account is signed in; with several, even a one-account
 * subset keeps its address heading so the chooser still says whose it is.
 */
export function groupCalendarsByAccount<T extends Pick<Calendar, 'localAccountId'>>(
  calendars: T[],
  accounts: TargetAccount[],
  activeAccountId: string | null | undefined,
): CalendarGroup<T>[] {
  const byKey = new Map<string, T[]>();
  for (const cal of calendars) {
    const key = calendarAccountKey(cal);
    byKey.set(key, [...(byKey.get(key) ?? []), cal]);
  }
  if (byKey.size <= 1) {
    const [key = ''] = byKey.keys();
    if (calendars.length === 0) return [];
    const account = key ? accounts.find((a) => a.id === key) : undefined;
    const label = key && accounts.length > 1 ? accountAddress(account) || key : null;
    return [{ key, label, calendars }];
  }
  const order = [
    ...(activeAccountId ? [activeAccountId] : []),
    ...accounts.map((a) => a.id).filter((id) => id !== activeAccountId),
    ...byKey.keys(),
  ];
  const groups: CalendarGroup<T>[] = [];
  for (const key of order) {
    const list = byKey.get(key);
    if (!list) continue;
    byKey.delete(key);
    const account = accounts.find((a) => a.id === key);
    groups.push({ key, label: key ? accountAddress(account) || key : null, calendars: list });
  }
  return groups;
}

/** Whether a calendar belongs to the account on screen. With one account, all do. */
function ofAccount(cal: Calendar, activeAccountId: string | null | undefined): boolean {
  return !cal.localAccountId || cal.localAccountId === activeAccountId;
}

/**
 * The calendar a new event preselects: the one last picked for the account
 * on screen, else that account's default calendar, else its first own one.
 * Another account's calendar only when the active one has none.
 */
export function preferredTarget(
  targets: Calendar[],
  activeAccountId: string | null | undefined,
  lastPicked?: Record<string, string>,
): Calendar | undefined {
  const accountKey = targets.some((c) => c.localAccountId) ? (activeAccountId ?? '') : '';
  const remembered = lastPicked?.[accountKey];
  const mine = targets.filter((c) => ofAccount(c, activeAccountId));
  return (remembered ? mine.find((c) => c.id === remembered) : undefined)
    ?? mine.find((c) => c.isDefault && !c.isShared)
    ?? mine.find((c) => !c.isShared)
    ?? mine[0]
    ?? targets.find((c) => c.isDefault)
    ?? targets[0];
}

/**
 * Each account's default calendar in a colour of its own (pim-p2-3). Both
 * Stalwarts give every new account's default calendar the same blue, so two
 * accounts' meetings looked alike. Only for display: the server keeps its
 * colour, and a colour the user set on the server that differs stays.
 */
export function distinctAccountDefaultColors<T extends Calendar>(calendars: T[]): T[] {
  const accounts = new Set(calendars.map(calendarAccountKey));
  if (accounts.size < 2) return calendars;
  const norm = (c: string | null | undefined) => (c ?? CALENDAR_COLORS[0]).toLowerCase();
  const used = new Set(calendars.map((c) => norm(c.color)));
  const taken = new Set<string>();
  const changed = new Map<string, string>();
  for (const cal of calendars) {
    if (!cal.isDefault || cal.isShared || !cal.localAccountId) continue;
    const color = norm(cal.color);
    if (!taken.has(color)) {
      taken.add(color);
      continue;
    }
    const next = CALENDAR_COLORS.find((c) => !used.has(c.toLowerCase()))
      ?? CALENDAR_COLORS.find((c) => !taken.has(c.toLowerCase()))
      ?? CALENDAR_COLORS[0];
    used.add(next.toLowerCase());
    taken.add(next.toLowerCase());
    changed.set(cal.id, next);
  }
  if (changed.size === 0) return calendars;
  return calendars.map((c) => (changed.has(c.id) ? { ...c, color: changed.get(c.id)! } : c));
}

/**
 * Where "Copy to <account>" puts an event (pim-p2-16): for every other
 * signed-in account with a calendar for events, that account's own default
 * one (or its first). An event moves only within its own account, since the
 * update goes to its own server, so the other account gets a copy.
 */
export function copyTargetsFor(
  event: Pick<CalendarEvent, 'localAccountId'>,
  targets: Calendar[],
  accounts: TargetAccount[],
): Array<{ account: TargetAccount; calendar: Calendar }> {
  const from = event.localAccountId;
  if (!from) return [];
  const result: Array<{ account: TargetAccount; calendar: Calendar }> = [];
  for (const account of accounts) {
    if (account.id === from) continue;
    const own = targets.filter((c) => c.localAccountId === account.id && !c.isShared);
    const calendar = own.find((c) => c.isDefault) ?? own[0];
    if (calendar) result.push({ account, calendar });
  }
  return result;
}

/**
 * The new event for a copy in another account: the same time, place, text
 * and repeat rule, under a new UID. Not its participants: the copy is the
 * user's own entry, and creating it must not invite anyone or answer for
 * the other account. Skipped occurrences stay skipped; changed ones don't
 * carry over, since they hold the participants' answers.
 */
export function buildCopyToCalendarData(event: CalendarEvent, calendarId: string): Partial<CalendarEvent> {
  const data: Partial<CalendarEvent> = {
    uid: generateUUID(),
    title: event.title,
    description: event.description,
    start: event.start,
    duration: event.duration,
    timeZone: event.timeZone,
    showWithoutTime: event.showWithoutTime,
    calendarIds: { [calendarId]: true },
    status: event.status === 'cancelled' ? 'cancelled' : 'confirmed',
    freeBusyStatus: event.freeBusyStatus,
    privacy: event.privacy,
  };
  if (event.endTimeZone && !event.showWithoutTime) data.endTimeZone = event.endTimeZone;
  if (event.descriptionContentType) data.descriptionContentType = event.descriptionContentType;
  if (event.locations) data.locations = structuredClone(event.locations);
  if (event.virtualLocations) data.virtualLocations = structuredClone(event.virtualLocations);
  if (event.alerts) data.alerts = structuredClone(event.alerts);
  if (event.recurrenceRules?.length) {
    data.recurrenceRules = structuredClone(event.recurrenceRules);
    if (event.excludedRecurrenceRules?.length) data.excludedRecurrenceRules = structuredClone(event.excludedRecurrenceRules);
    const skipped = Object.entries(event.recurrenceOverrides ?? {}).filter(([, patch]) => (patch as { excluded?: boolean } | null)?.excluded === true);
    if (skipped.length) data.recurrenceOverrides = Object.fromEntries(skipped.map(([id]) => [id, { excluded: true }])) as CalendarEvent['recurrenceOverrides'];
  }
  return sanitizeOutgoingCalendarEventData(data);
}
